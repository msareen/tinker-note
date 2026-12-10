'use client'

/**
 * What a browser tab does when the vault changed underneath it on another
 * device: the key was rotated, encryption was turned off, or a vault was
 * created again. This tab still holds the *old* key, so anything it encrypts
 * now is refused by the server (`lib/vaultWriteGuard.ts`: `stale-vault`,
 * `no-vault`, `vault-encrypted`) — correctly, since nobody could read it.
 *
 * Two triggers, both cheap:
 * - the sync loop sees `GET /api/manifest`'s `vault` summary differ from the
 *   vault this tab knows ({@link vaultSummaryDiffers});
 * - a save or replay gets one of those refusals ({@link isVaultRefusal}).
 *
 * What happens then ({@link handleVaultChanged}):
 * 1. **Rescue first, while the old key is still in memory.** Every note this
 *    device hasn't synced yet is decrypted to plaintext and held here.
 * 2. Lock, and re-check the vault (`vaultStore#checkVault`): a trusted device
 *    or a server-managed vault unlocks again by itself; otherwise the unlock
 *    gate asks for the password.
 * 3. Once the vault is usable again (unlocked, or gone), the rescued notes are
 *    written back to the local cache — encrypted with the *new* key, or as
 *    plaintext if encryption was turned off — still marked unsynced, so the
 *    next sync pushes them.
 *
 * A rescue is held in memory only: plaintext must never be persisted by a
 * locked tab. If the tab is closed before it unlocks again, the unsynced edits
 * stay in IndexedDB under the old key — the same as before this module, and
 * never pushed in a form nobody can read.
 */

import * as keyring from '@/lib/crypto/keyring'
import type { BackendResult } from '@/lib/backend/types'
import { isEnvelope } from '@/lib/crypto/envelope'
import { getAllNotes, putNote, type CachedNote } from '@/lib/noteCache'
import { useVaultStore } from '@/store/vaultStore'
import { useToastStore } from '@/store/toastStore'
import type { VaultFile } from '@/types/api'

/** The refusals that mean "the vault changed", as opposed to an ordinary 409 such as "file already exists". */
const VAULT_REFUSALS = new Set(['no-vault', 'stale-vault', 'vault-encrypted'])

export function isVaultRefusal(errorCode: unknown): boolean {
  return typeof errorCode === 'string' && VAULT_REFUSALS.has(errorCode)
}

/** The vault-guardrail code a failed backend call carries, or null for any other outcome. */
export function vaultRefusalCode(res: BackendResult<unknown>): string | null {
  if (res.ok) return null
  return res.code === 'vault-encrypted' || res.code === 'stale-vault' || res.code === 'no-vault' ? res.code : null
}

/** The vault summary `GET /api/manifest` carries. `null` = no vault. */
export type ManifestVaultSummary = { gen: number; access: NonNullable<VaultFile['access']> } | null

/**
 * True when the server's vault is no longer the one this tab is using. Mode
 * changes (`access`) alone don't count: turning server management on or off
 * keeps the same key, and only the rotation that follows switching it off
 * changes `gen`.
 */
export function vaultSummaryDiffers(
  server: ManifestVaultSummary | undefined,
  known: VaultFile | null,
  sessionGen: number | null = null,
): boolean {
  if (server === undefined) return false // an older server without the field
  if (!server || !known) return !!server !== !!known
  // The key this tab actually encrypts with is what matters: right after this
  // tab finishes a rotation it already holds the new key while the store's copy
  // of the vault catches up a moment later.
  return server.gen !== (sessionGen ?? known.gen)
}

let handling: Promise<void> | null = null

/**
 * Rescue unsynced edits, lock, re-check the vault, then put the rescued edits
 * back under whatever key is current. Concurrent calls share one run.
 */
export function handleVaultChanged(): Promise<void> {
  if (!handling) {
    handling = run().finally(() => {
      handling = null
    })
  }
  return handling
}

async function run(): Promise<void> {
  const rescued = await rescueUnsyncedNotes()

  useToastStore
    .getState()
    .add(
      'warning',
      'Encryption settings changed on another device. Unlock again to continue — unsynced edits are kept.',
    )

  keyring.lock()
  const store = useVaultStore.getState()
  await store.checkVault()

  if (rescued.length === 0) return
  await whenVaultUsable()
  for (const note of rescued) {
    // putNote encrypts with the current key when unlocked, and stores
    // plaintext when there is no vault — exactly the form the server accepts.
    await putNote({ ...note, dirty: true })
  }
  const n = rescued.length
  useToastStore.getState().add('info', `${n} unsynced note${n === 1 ? '' : 's'} kept and will sync shortly.`)
}

/** Decrypts every unsynced note with the key this tab still holds. Ones that can't be decrypted are left alone. */
async function rescueUnsyncedNotes(): Promise<CachedNote[]> {
  const out: CachedNote[] = []
  const dirty = (await getAllNotes()).filter((n) => n.dirty)
  for (const note of dirty) {
    if (!isEnvelope(note.content)) {
      out.push(note)
      continue
    }
    if (!keyring.isUnlocked()) continue
    try {
      out.push({ ...note, content: await keyring.decryptNote(note.content, note.path) })
    } catch {
      // Encrypted with a key this tab doesn't have either: nothing to rescue.
    }
  }
  return out
}

/** Resolves once the vault is unlocked again, or confirmed gone. */
function whenVaultUsable(): Promise<void> {
  const ready = () => {
    const { status } = useVaultStore.getState()
    return status === 'unlocked' || status === 'no-vault'
  }
  if (ready()) return Promise.resolve()
  return new Promise((resolve) => {
    const unsubscribe = useVaultStore.subscribe(() => {
      if (ready()) {
        unsubscribe()
        resolve()
      }
    })
  })
}
