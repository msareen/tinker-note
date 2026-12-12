import { runConversion, type ConversionDirection, type ConversionProgress, type ConversionResult } from './vaultConversion'
import { backend } from '@/lib/activeBackend'
import { createConversionIO } from './vaultConversionIO'
import {
  deleteVaultFile,
  fetchVault,
  fetchVaultScan,
  updateVaultWithRetry,
  VaultIncompleteError,
} from './vaultFile'
import { pauseSync } from '@/lib/syncPause'
import { clearAllDocs } from '@/lib/docCache'
import { clearAllNotes, getAllNotes } from '@/lib/noteCache'
import { count as queuedMutationCount } from '@/lib/backend/sync/mutationQueue'
import { useEditorStore } from '@/store/editorStore'
import * as keyring from './keyring'
import type { VaultFile, VaultScan } from '@/types/api'

/**
 * Turning encryption on for an existing vault ("enrollment") and turning it
 * off again ("Disable encryption") — the orchestration around
 * `vaultConversion.ts`'s per-item pass. See
 * `feature/e2ee-vault/phase-3.6-enrollment-and-disable.md` for the design.
 *
 * Both follow one shape: pause background sync, convert everything, **ask the
 * server what is actually left** (its own header-only scan, not our counters),
 * and only then make the one irreversible-ish state change — recording the
 * vault `'done'` or deleting it. A run that didn't finish cleanly never makes
 * that change, so the vault is always left in a state the app opens and the run
 * can resume from.
 */

// ---------------------------------------------------------------------------
// Pre-flight
// ---------------------------------------------------------------------------

export interface PreflightInput {
  unlocked: boolean
  online: boolean
  /** Open tabs with unsaved edits. */
  dirtyTabs: number
  /** Notes cached locally with edits not yet pushed. */
  dirtyNotes: number
  /** Offline create/delete/rename operations still queued. */
  queuedMutations: number
}

/**
 * Reasons a conversion must not start yet, as user-facing sentences; empty
 * means clear to go. Every one is about something that would otherwise be
 * converted *around* — an unsaved edit, or a queued write that would replay in
 * the wrong form afterwards.
 */
export function assessPreflight(input: PreflightInput): string[] {
  const blockers: string[] = []
  if (!input.unlocked) blockers.push('Unlock your vault first.')
  if (!input.online) blockers.push("You're offline. Connect to your server and try again.")
  if (input.dirtyTabs > 0) {
    blockers.push(
      `${input.dirtyTabs} open note${input.dirtyTabs === 1 ? ' has' : 's have'} unsaved changes — save (Ctrl+S) or close ${
        input.dirtyTabs === 1 ? 'it' : 'them'
      } first.`,
    )
  }
  const unsynced = input.dirtyNotes + input.queuedMutations
  if (unsynced > 0) {
    blockers.push(
      `${unsynced} change${unsynced === 1 ? ' is' : 's are'} still waiting to sync to the server. Wait for sync to finish.`,
    )
  }
  return blockers
}

/** Reads the live inputs for {@link assessPreflight} from the editor, the offline cache and the browser. */
export async function gatherPreflight(): Promise<PreflightInput> {
  const dirtyNotes = (await getAllNotes()).filter((n) => n.dirty).length
  return {
    unlocked: keyring.isUnlocked(),
    online: typeof navigator === 'undefined' ? true : navigator.onLine,
    dirtyTabs: useEditorStore.getState().openTabs.filter((t) => t.isDirty).length,
    dirtyNotes,
    queuedMutations: await queuedMutationCount(),
  }
}

// ---------------------------------------------------------------------------
// Running a conversion to completion
// ---------------------------------------------------------------------------

export interface LifecycleOptions {
  onProgress?: (progress: ConversionProgress & { pass: number }) => void
  signal?: AbortSignal
}

export interface LifecycleOutcome {
  /** True only if the final state change was made (vault marked `'done'`, or deleted). */
  completed: boolean
  result: ConversionResult
  /** The server's own count of what is left, from after the last pass. */
  scan: VaultScan
  /** The vault record afterwards; `null` once it has been deleted. */
  vault: VaultFile | null
}

const MAX_PASSES = 3

/**
 * What the server still sees in the *source* form for this direction. Zero
 * (together with no failures) is the condition for finalizing.
 *
 * Plugin data counts both ways: it is in the vault's form like a note, and deleting the vault would
 * orphan any envelope left behind.
 *
 * Attachments count when decrypting — deleting the vault would orphan any
 * still-encrypted attachment — but not when encrypting, where a leftover
 * plaintext attachment is reported to the user rather than blocking the run.
 */
export function remainingToConvert(direction: ConversionDirection, scan: VaultScan): number {
  // `?? 0`: a server from before plugin data doesn't send those two counts.
  const pluginData = direction === 'encrypt' ? (scan.plaintextPluginData ?? 0) : (scan.envelopePluginData ?? 0)
  return direction === 'encrypt'
    ? scan.plaintextNotes + scan.plaintextRecycle + pluginData
    : scan.envelopeNotes + scan.envelopeRecycle + scan.encryptedMedia + pluginData
}

function mergeResults(a: ConversionResult, b: ConversionResult): ConversionResult {
  return {
    converted: {
      note: a.converted.note + b.converted.note,
      recycle: a.converted.recycle + b.converted.recycle,
      attachment: a.converted.attachment + b.converted.attachment,
      'plugin-data': a.converted['plugin-data'] + b.converted['plugin-data'],
    },
    // What was skipped on the *last* pass is the meaningful number — earlier
    // passes' skips are the very items a later pass converted.
    skipped: b.skipped,
    failed: b.failed,
    aborted: a.aborted || b.aborted,
  }
}

/**
 * Converts, re-scans, and converts again if the server still sees work — a few
 * passes at most. A second pass is cheap (everything already done is skipped)
 * and covers a note another device saved in the old form mid-run.
 */
async function convertUntilClean(
  direction: ConversionDirection,
  options: LifecycleOptions,
): Promise<{ result: ConversionResult; scan: VaultScan }> {
  const io = createConversionIO()
  let result: ConversionResult | null = null
  let scan: VaultScan

  for (let pass = 1; ; pass++) {
    const current = await runConversion(direction, io, {
      signal: options.signal,
      onProgress: (p) => options.onProgress?.({ ...p, pass }),
    })
    result = result ? mergeResults(result, current) : current
    scan = await fetchVaultScan()

    const blocked = result.failed.some((f) => f.kind !== 'attachment' || direction === 'decrypt')
    if (result.aborted || blocked) break
    if (remainingToConvert(direction, scan) === 0) break
    if (pass >= MAX_PASSES) break
  }
  return { result, scan }
}

async function purgeRecycleBin(): Promise<void> {
  const res = await backend().recycle.empty()
  if (!res.ok) throw new Error(`Emptying the recycle bin failed (${res.status})`)
}

/** Drops every local copy that is now in the wrong form. Callers have already verified nothing is unsynced. */
async function discardLocalCaches(): Promise<void> {
  await clearAllNotes()
  await clearAllDocs()
}

// ---------------------------------------------------------------------------
// Enrollment — encrypt an existing vault's notes
// ---------------------------------------------------------------------------

export interface EnrollmentOptions extends LifecycleOptions {
  /** Permanently delete the recycle bin instead of encrypting its notes. */
  purgeRecycle?: boolean
}

/**
 * Encrypts every existing note, deleted note and attachment, then records the
 * vault as `enrollment.state: 'done'` — from which point the server rejects
 * plaintext note writes. Resumable: run it again on a half-finished vault and it
 * converts only what's left.
 *
 * Recorded as done only when no note or recycled note failed *and* the server's
 * own scan finds no plaintext note left. Attachment failures don't block it —
 * they stay plaintext and are reported in `result.failed`.
 */
export async function runEncryptionEnrollment(options: EnrollmentOptions = {}): Promise<LifecycleOutcome> {
  const release = pauseSync()
  try {
    if (options.purgeRecycle) await purgeRecycleBin()

    const { result, scan } = await convertUntilClean('encrypt', options)
    const notesFailed = result.failed.some((f) => f.kind !== 'attachment')
    if (result.aborted || notesFailed || remainingToConvert('encrypt', scan) > 0) {
      return { completed: false, result, scan, vault: await fetchVault() }
    }

    let vault: VaultFile
    try {
      vault = await updateVaultWithRetry((current) => {
        if (!current) throw new Error('No vault to finish enrolling')
        const { direction: _direction, ...enrollment } = current.enrollment
        void _direction
        return { ...current, enrollment: { ...enrollment, state: 'done' } }
      })
    } catch (err) {
      // The server's own scan disagreed with ours — surface its counts and let
      // the user run again rather than claim a completion it refused.
      if (err instanceof VaultIncompleteError) {
        return { completed: false, result, scan: err.scan, vault: await fetchVault() }
      }
      throw err
    }

    await discardLocalCaches()
    return { completed: true, result, scan, vault }
  } finally {
    release()
  }
}

// ---------------------------------------------------------------------------
// Disable encryption — decrypt everything and delete the vault
// ---------------------------------------------------------------------------

/**
 * Decrypts every note, deleted note and attachment in place, then deletes
 * `.vault.json`.
 *
 * The vault is first marked `running` + `decrypting` — which makes the server
 * accept plaintext note writes, and tells a second device (or a later session)
 * that this is a half-finished *disable*, not a half-finished enrollment.
 * Deleting the vault destroys the only way to read any envelope still on disk,
 * so the final step happens **only** if nothing failed and the server's own scan
 * finds no envelope or encrypted attachment left — and the server independently
 * refuses the delete otherwise.
 *
 * The caller is responsible for what comes after a `completed` outcome: locking
 * the keyring and resetting vault UI state (`store/vaultStore.ts#finishDisable`).
 */
export async function runDisableEncryption(options: LifecycleOptions = {}): Promise<LifecycleOutcome> {
  const release = pauseSync()
  try {
    await updateVaultWithRetry((current) => {
      if (!current) throw new Error('No vault to disable')
      return { ...current, enrollment: { state: 'running', direction: 'decrypting' } }
    })

    const { result, scan } = await convertUntilClean('decrypt', options)
    if (result.aborted || result.failed.length > 0 || remainingToConvert('decrypt', scan) > 0) {
      return { completed: false, result, scan, vault: await fetchVault() }
    }

    const fresh = await fetchVault()
    if (fresh) {
      try {
        await deleteVaultFile(fresh.rev)
      } catch (err) {
        if (err instanceof VaultIncompleteError) {
          return { completed: false, result, scan: err.scan, vault: await fetchVault() }
        }
        throw err
      }
    }

    await discardLocalCaches()
    return { completed: true, result, scan, vault: null }
  } finally {
    release()
  }
}

/**
 * Backs out of a half-finished "Disable encryption": flips the vault back to
 * `encrypting`, after which the enrollment wizard offers to re-encrypt whatever
 * was already decrypted. Nothing is converted here.
 */
export async function abortDisableEncryption(): Promise<VaultFile> {
  return updateVaultWithRetry((current) => {
    if (!current) throw new Error('No vault')
    return { ...current, enrollment: { state: 'running', direction: 'encrypting' } }
  })
}
