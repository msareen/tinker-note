/**
 * One pass of the bidirectional sync: manifest → drain the offline mutation queue →
 * push dirty notes → diff the manifest → reconcile the IndexedDB cache.
 *
 * Lives under `lib/backend/sync/` because it is a transport concern of a server
 * backend (a `local` backend has no server, no offline queue and no cache to
 * reconcile; `capabilities.sync` is false there). It talks to whatever
 * `backend()` is installed, so it runs under `bun test` against `MemoryBackend`.
 *
 * Conflict rule: dirty beats mtime. A note is only pulled when
 * `serverMtime > client.mtime && !client.dirty` — a locally edited note is never
 * overwritten by the server, however much newer the server's copy is.
 */
import { backend, reportUnauthorized } from '@/lib/activeBackend'
import type { BackendResult } from '@/lib/backend/types'
import { getAllNotes, putNote, deleteNote, putSyncMeta } from '@/lib/noteCache'
import {
  peekAll as peekMutations,
  remove as removeMutation,
  count as mutationCount,
  type StoredMutation,
} from './mutationQueue'
import type { ManifestResponse } from '@/lib/manifest'
import type { FileContent } from '@/types'
import { decodeEnvelope, isEnvelope } from '@/lib/crypto/envelope'
import { decryptNote, getSessionGen } from '@/lib/crypto/keyring'
import { isSyncPaused } from '@/lib/syncPause'
import { handleVaultChanged, vaultRefusalCode, vaultSummaryDiffers } from '@/lib/vaultChange'
import { useVaultStore } from '@/store/vaultStore'

/**
 * Fetches and decrypts a note's content, returning plaintext.
 *
 * Decrypting here (rather than storing the raw envelope straight through) is
 * what makes `putNote` — called with the result — observe this path's real
 * envelope id via `decryptNote`'s side effect (see
 * `lib/crypto/recordIds.ts`), so a later local edit of a note that arrived
 * purely through sync (never opened, never read through `getNote`) reuses
 * its existing id instead of minting a fresh one.
 */
async function fetchNoteContent(path: string): Promise<{ content: string; mtime: number } | null> {
  try {
    const res = await backend().read(path)
    if (!res.ok) return null
    const data: FileContent = res.data
    const content = isEnvelope(data.content) ? await decryptNote(data.content, path) : data.content
    return { content, mtime: data.mtime }
  } catch {
    return null
  }
}

const warnedStale = new Set<string>()

/**
 * True for an envelope this tab can't push: no key is held (the vault was
 * removed, or the tab is locked), or it was encrypted under an older key
 * generation than the one this tab now uses (a rotation it couldn't rescue).
 */
function isStaleEnvelope(content: string): boolean {
  if (!isEnvelope(content)) return false
  const gen = getSessionGen()
  if (gen === null) return true
  try {
    return decodeEnvelope(content).header.gen < gen
  } catch {
    return false
  }
}

/**
 * Pushes `content` to the server exactly as given — deliberately no
 * encryption here. Every caller sources `content` from `getAllNotes()`
 * (`lib/noteCache.ts`), and `putNote` already encrypted it (if the vault was
 * unlocked) at the moment it was cached; forwarding it unchanged is what the
 * server should receive. Encrypting again here would double-wrap an already-
 * encrypted envelope as if it were plaintext.
 */
async function pushNote(path: string, content: string, mtime: number): Promise<boolean> {
  if (isStaleEnvelope(content)) {
    // Encrypted under a key this tab no longer has (rescued notes were already
    // re-encrypted by lib/vaultChange.ts; this one couldn't be). The server would
    // refuse it and re-trigger the vault-change handler every tick, locking the
    // tab each time — keep it unsynced locally instead, and say so once.
    if (!warnedStale.has(path)) {
      warnedStale.add(path)
      console.warn(`[syncLoop] ${path}: unsynced copy is encrypted with an old key and can't be synced`)
    }
    return false
  }
  try {
    const res = await backend().update(path, content, { mtime })
    // Refused because the vault changed on another device (this copy is
    // encrypted with a replaced key, or plaintext into an encrypted vault):
    // the note stays unsynced and the tab re-checks the vault, rescuing its
    // unsynced edits under the current key. Not a silent retry forever.
    if (vaultRefusalCode(res)) void handleVaultChanged()
    return res.ok
  } catch {
    return false
  }
}

/**
 * Replays one queued mutation. Returns:
 *   'ok'      — applied successfully
 *   'resolve' — server says it's already gone / already exists; treat as done
 *   'retry'   — network failure, or refused because the vault changed (see
 *               lib/vaultChange.ts) — keep it and abort the drain so ordering
 *               survives; the next tick retries
 *   'fatal'   — non-retryable error; drop and warn
 */
async function applyMutation(m: StoredMutation): Promise<'ok' | 'resolve' | 'retry' | 'fatal'> {
  try {
    let res: BackendResult<unknown>
    switch (m.kind) {
      case 'createFile':
        res = await backend().create(m.path, m.content)
        break
      case 'deleteFile':
        res = await backend().remove(m.path)
        break
      case 'rename':
        res = await backend().rename(m.oldPath, m.newPath)
        break
      case 'createFolder':
        res = await backend().mkdir(m.path)
        break
      case 'deleteFolder':
        res = await backend().rmdir(m.path)
        break
    }
    if (res.ok) return 'ok'
    // A 409 normally means "already exists" (already applied). The vault
    // guardrails also answer 409, and treating those as done would silently
    // drop a note created offline — keep it instead.
    if (vaultRefusalCode(res)) {
      void handleVaultChanged()
      // An offline-created note is also in noteCache, marked dirty
      // (lib/backend/sync/offlineMutations.ts), and the vault-change rescue re-encrypts that
      // copy under the current key; the push step then creates it with a PUT.
      // Its queued content can't be re-encrypted, so retrying it would block the
      // drain forever — drop it.
      if (m.kind === 'createFile') return 'resolve'
      return 'retry'
    }
    if (res.status === 404 || res.status === 409) {
      console.warn(`[syncLoop] mutation ${m.kind} ${'path' in m ? m.path : m.oldPath}: ${res.status}, treating as resolved`)
      return 'resolve'
    }
    console.error(`[syncLoop] mutation ${m.kind} failed: HTTP ${res.status}`)
    return 'fatal'
  } catch {
    return 'retry'
  }
}

/**
 * Runs one sync pass. Resolves to `didWork` (something changed locally, so the UI
 * should refresh), or `false` when the pass was skipped, interrupted or found
 * nothing to do.
 */
export async function runSyncPass(): Promise<boolean> {
  // A vault conversion (enroll / disable encryption) is rewriting every note
  // on the server; syncing a half-converted vault would mix forms in the cache.
  if (isSyncPaused()) return false
  // A backend with no server (Local mode) has nothing to sync with.
  if (!backend().capabilities.sync) return false

  // ── Step 1: Fetch manifest (also serves as Pi health check) ──────────
  let manifest: ManifestResponse
  try {
    const res = await backend().manifest()
    if (res.status === 401) {
      reportUnauthorized({ callbackUrl: '/login' })
      return false
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    manifest = res.data
  } catch (e) {
    await putSyncMeta({
      key: 'lastSync',
      manifestFetchedAt: Math.floor(Date.now() / 1000),
      piOnline: false,
      lastError: e instanceof Error ? e.message : 'Pi unreachable',
      pendingMutations: await mutationCount(),
    })
    return false
  }

  const now = () => Math.floor(Date.now() / 1000)

  // The vault changed on another device (rotated, turned off, created
  // again) since this tab unlocked it: anything pushed now would be
  // encrypted with a replaced key and refused. Re-check it first.
  if (vaultSummaryDiffers(manifest.vault, useVaultStore.getState().vault, getSessionGen())) {
    void handleVaultChanged()
    return false
  }

  // ── Step 2a: Drain offline mutation queue first ──────────────────────
  const queued = await peekMutations()
  let drainAborted = false
  for (const m of queued) {
    const result = await applyMutation(m)
    if (result === 'ok' || result === 'resolve') {
      await removeMutation(m.id)
    } else if (result === 'retry') {
      drainAborted = true
      break
    } else {
      // fatal — drop the bad mutation so it doesn't wedge the queue
      await removeMutation(m.id)
    }
  }
  if (drainAborted) {
    await putSyncMeta({
      key: 'lastSync',
      manifestFetchedAt: now(),
      piOnline: false,
      lastError: 'Offline replay interrupted',
      pendingMutations: await mutationCount(),
    })
    return false
  }

  // ── Step 2b: Push dirty notes (offline edits) ────────────────────────
  const allNotes = await getAllNotes()
  for (const note of allNotes.filter((n) => n.dirty)) {
    const ok = await pushNote(note.path, note.content, note.mtime)
    if (ok) {
      await putNote({ ...note, dirty: false, syncedAt: now() })
    }
  }

  // ── Step 3: Diff manifest against IndexedDB ───────────────────────────
  const currentNotes = await getAllNotes()
  const clientMap = new Map(currentNotes.map((n) => [n.path, n]))
  const serverPaths = new Set(Object.keys(manifest.notes))
  let didWork = queued.length > 0

  for (const [serverPath, { mtime: serverMtime }] of Object.entries(manifest.notes)) {
    const client = clientMap.get(serverPath)

    if (!client) {
      const fetched = await fetchNoteContent(serverPath)
      if (fetched) {
        await putNote({
          path: serverPath,
          mtime: serverMtime,
          content: fetched.content,
          syncedAt: now(),
          dirty: false,
        })
        didWork = true
      }
    } else if (serverMtime > client.mtime && !client.dirty) {
      const fetched = await fetchNoteContent(serverPath)
      if (fetched) {
        await putNote({ ...client, mtime: serverMtime, content: fetched.content, syncedAt: now(), dirty: false })
        didWork = true
      }
    } else if (client.mtime > serverMtime) {
      const ok = await pushNote(client.path, client.content, client.mtime)
      if (ok) {
        await putNote({ ...client, dirty: false, syncedAt: now() })
        didWork = true
      }
    }
  }

  // ── Step 4: Handle notes absent from manifest ─────────────────────────
  for (const client of currentNotes) {
    if (serverPaths.has(client.path)) continue

    if (client.dirty) {
      const ok = await pushNote(client.path, client.content, client.mtime)
      if (ok) {
        await putNote({ ...client, dirty: false, syncedAt: now() })
        didWork = true
      }
    } else {
      await deleteNote(client.path)
      didWork = true
    }
  }

  // ── Step 5: Update sync state ─────────────────────────────────────────
  const remaining = await mutationCount()
  const dirtyCount = (await getAllNotes()).filter((n) => n.dirty).length
  await putSyncMeta({
    key: 'lastSync',
    manifestFetchedAt: now(),
    piOnline: true,
    lastError: undefined,
    pendingMutations: remaining + dirtyCount,
  })

  return didWork
}
