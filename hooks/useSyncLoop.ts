'use client'

import { useEffect, useRef, useCallback } from 'react'
import { signOut } from 'next-auth/react'
import {
  getAllNotes,
  putNote,
  deleteNote,
  putSyncMeta,
} from '@/lib/noteCache'
import {
  peekAll as peekMutations,
  remove as removeMutation,
  count as mutationCount,
  type StoredMutation,
} from '@/lib/mutationQueue'
import type { ManifestResponse } from '@/lib/manifest'
import type { FileContent } from '@/types'
import { decodeEnvelope, isEnvelope } from '@/lib/crypto/envelope'
import { decryptNote, getSessionGen } from '@/lib/crypto/keyring'
import { isSyncPaused } from '@/lib/syncPause'
import { handleVaultChanged, vaultRefusalCode, vaultSummaryDiffers } from '@/lib/vaultChange'
import { useVaultStore } from '@/store/vaultStore'

const SYNC_INTERVAL_MS = 30_000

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
    const res = await fetch(`/api/files?path=${encodeURIComponent(path)}`)
    if (!res.ok) return null
    const data: FileContent = await res.json()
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
    const res = await fetch('/api/files', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, content, mtime }),
    })
    // Refused because the vault changed on another device (this copy is
    // encrypted with a replaced key, or plaintext into an encrypted vault):
    // the note stays unsynced and the tab re-checks the vault, rescuing its
    // unsynced edits under the current key. Not a silent retry forever.
    if (await vaultRefusalCode(res)) void handleVaultChanged()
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
    let res: Response
    switch (m.kind) {
      case 'createFile':
        res = await fetch('/api/files', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: m.path, content: m.content }),
        })
        break
      case 'deleteFile':
        res = await fetch(`/api/files?path=${encodeURIComponent(m.path)}`, {
          method: 'DELETE',
        })
        break
      case 'rename':
        res = await fetch('/api/files/rename', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ oldPath: m.oldPath, newPath: m.newPath }),
        })
        break
      case 'createFolder':
        res = await fetch('/api/folders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: m.path }),
        })
        break
      case 'deleteFolder':
        res = await fetch(`/api/folders?path=${encodeURIComponent(m.path)}`, {
          method: 'DELETE',
        })
        break
    }
    if (res.ok) return 'ok'
    // A 409 normally means "already exists" (already applied). The vault
    // guardrails also answer 409, and treating those as done would silently
    // drop a note created offline — keep it instead.
    if (await vaultRefusalCode(res)) {
      void handleVaultChanged()
      // An offline-created note is also in noteCache, marked dirty
      // (lib/offlineMutations.ts), and the vault-change rescue re-encrypts that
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
 * Bidirectional sync loop.
 *
 * - Runs on mount, every 30 seconds, and whenever the browser fires 'online'.
 * - Manifest fetch doubles as the Pi health check — no separate ping needed.
 * - Drains the offline mutation queue (creates/deletes/renames) before pulling.
 * - Dirty note content is pushed before pulling.
 * - Conflict rule: dirty beats mtime. A note is only pulled when
 *   `serverMtime > client.mtime && !client.dirty` (see Step 3) — a locally
 *   edited note is never overwritten by the server, however much newer the
 *   server's copy is. This was previously (inaccurately) described here as
 *   "last-write-wins by mtime".
 *
 * Returns `{ runSync }` so the diagnostics UI can trigger a manual sync.
 */
export function useSyncLoop(onSyncComplete?: () => void) {
  const syncingRef = useRef(false)

  const runSync = useCallback(async () => {
    if (syncingRef.current) return
    // A vault conversion (enroll / disable encryption) is rewriting every note
    // on the server; syncing a half-converted vault would mix forms in the cache.
    if (isSyncPaused()) return
    syncingRef.current = true

    try {
      // ── Step 1: Fetch manifest (also serves as Pi health check) ──────────
      let manifest: ManifestResponse
      try {
        const res = await fetch('/api/manifest')
        if (res.status === 401) {
          signOut({ callbackUrl: '/login' })
          return
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        manifest = await res.json()
      } catch (e) {
        await putSyncMeta({
          key: 'lastSync',
          manifestFetchedAt: Math.floor(Date.now() / 1000),
          piOnline: false,
          lastError: e instanceof Error ? e.message : 'Pi unreachable',
          pendingMutations: await mutationCount(),
        })
        return
      }

      const now = () => Math.floor(Date.now() / 1000)

      // The vault changed on another device (rotated, turned off, created
      // again) since this tab unlocked it: anything pushed now would be
      // encrypted with a replaced key and refused. Re-check it first.
      if (vaultSummaryDiffers(manifest.vault, useVaultStore.getState().vault, getSessionGen())) {
        void handleVaultChanged()
        return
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
        return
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

      if (didWork) onSyncComplete?.()
    } finally {
      syncingRef.current = false
    }
  }, [onSyncComplete])

  useEffect(() => {
    runSync()
    const interval = setInterval(runSync, SYNC_INTERVAL_MS)
    window.addEventListener('online', runSync)
    return () => {
      clearInterval(interval)
      window.removeEventListener('online', runSync)
    }
  }, [runSync])

  return { runSync }
}
