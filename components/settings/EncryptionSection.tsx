'use client'

/**
 * "Encrypt existing notes" (enrollment) and "Disable encryption" — the two
 * whole-vault conversions. Mounted inside `VaultSecurityModal`.
 *
 * Both are deliberately blunt about what they can't do: encrypting doesn't
 * erase the plaintext that was already on the disk, and published/shared copies
 * stay public by design. That honesty is the point of the wording below — see
 * `feature/e2ee-vault/phase-3.6-enrollment-and-disable.md`.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, Download, Loader2, LockKeyhole, ShieldCheck, ShieldOff } from 'lucide-react'
import { useVaultStore } from '@/store/vaultStore'
import * as keyring from '@/lib/crypto/keyring'
import { fetchVault, fetchVaultScan } from '@/lib/crypto/vaultFile'
import {
  abortDisableEncryption,
  assessPreflight,
  gatherPreflight,
  runDisableEncryption,
  runEncryptionEnrollment,
  type LifecycleOutcome,
} from '@/lib/crypto/vaultLifecycle'
import { buildZip, collectDecryptedNotes, downloadBytes } from '@/lib/crypto/exportZip'
import { createConversionIO } from '@/lib/crypto/vaultConversionIO'
import type { ConversionKind } from '@/lib/crypto/vaultConversion'
import { PasswordField } from '@/components/vault/UnlockGate'
import type { VaultScan } from '@/types/api'

const PHASE_LABEL: Record<ConversionKind, string> = {
  note: 'Notes',
  recycle: 'Deleted notes',
  attachment: 'Attachments',
  'plugin-data': 'Plugin data',
}

interface Progress {
  phase: ConversionKind
  done: number
  total: number
  pass: number
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}

function Heading({ children }: { children: React.ReactNode }) {
  return (
    <label className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-2">
      {children}
    </label>
  )
}

function Callout({ tone, children }: { tone: 'warning' | 'danger'; children: React.ReactNode }) {
  const cls =
    tone === 'danger'
      ? 'bg-danger/10 border-danger/30 text-danger'
      : 'bg-warning/10 border-warning/30 text-[var(--fg)]'
  return (
    <div className={`mb-2 p-2 rounded-sm border text-xs flex items-start gap-2 ${cls}`}>
      <AlertTriangle size={12} className={`mt-0.5 shrink-0 ${tone === 'warning' ? 'text-warning' : ''}`} />
      <div>{children}</div>
    </div>
  )
}

function Blockers({ items, onRecheck }: { items: string[]; onRecheck: () => void }) {
  if (items.length === 0) return null
  return (
    <Callout tone="danger">
      <ul className="list-disc pl-4 space-y-0.5">
        {items.map((b) => (
          <li key={b}>{b}</li>
        ))}
      </ul>
      <button onClick={onRecheck} className="mt-1.5 underline">
        Check again
      </button>
    </Callout>
  )
}

/**
 * Downloads a decrypted `.zip` of every note and deleted note, built in the
 * browser — plaintext never touches the server. The safety net for both
 * operations; attachments are not included (they can be gigabytes).
 */
function BackupBlock({ confirmed, onConfirmed }: { confirmed: boolean; onConfirmed: (v: boolean) => void }) {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function download() {
    setBusy(true)
    setError(null)
    setNote(null)
    try {
      const { entries, skipped } = await collectDecryptedNotes(createConversionIO(), (done, total) =>
        setNote(`Reading notes… ${done}/${total}`),
      )
      const zip = buildZip(entries)
      downloadBytes(`tinker-note-backup-${new Date().toISOString().slice(0, 10)}.zip`, zip)
      setNote(
        `Saved ${plural(entries.length, 'note')}.` +
          (skipped.length ? ` ${skipped.length} could not be read and are NOT in the backup: ${skipped.slice(0, 3).join(', ')}${skipped.length > 3 ? '…' : ''}.` : ''),
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backup failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mb-2 p-2 rounded-sm border border-[var(--border)]">
      <p className="text-[11px] text-[var(--icon-muted)] mb-1.5">
        Download a plain copy of your notes first. It&apos;s made in your browser and doesn&apos;t include attachments.
      </p>
      <button
        onClick={download}
        disabled={busy}
        className="flex items-center gap-1.5 text-xs py-1.5 px-2 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)] disabled:opacity-50"
      >
        {busy ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
        Download notes backup (.zip)
      </button>
      {note && <p className="text-[11px] text-[var(--icon-muted)] mt-1.5">{note}</p>}
      {error && <p className="text-[11px] text-danger mt-1.5">{error}</p>}
      <label className="flex items-start gap-2 mt-2 text-xs cursor-pointer">
        <input type="checkbox" checked={confirmed} onChange={(e) => onConfirmed(e.target.checked)} className="mt-0.5" />
        <span>I have a backup of my notes.</span>
      </label>
    </div>
  )
}

function ProgressView({ progress, onCancel, cancelling }: { progress: Progress | null; onCancel: () => void; cancelling: boolean }) {
  return (
    <div>
      <div className="text-xs text-[var(--icon-muted)] flex items-center gap-2 mb-1.5">
        <Loader2 size={12} className="animate-spin" />
        {progress
          ? `${PHASE_LABEL[progress.phase]}… ${progress.done}/${progress.total}${progress.pass > 1 ? ` (pass ${progress.pass})` : ''}`
          : 'Starting…'}
      </div>
      {progress && progress.total > 0 && (
        <div className="h-1 rounded-sm bg-[var(--border)] overflow-hidden mb-2">
          <div className="h-full bg-[var(--accent)]" style={{ width: `${(progress.done / progress.total) * 100}%` }} />
        </div>
      )}
      <p className="text-[11px] text-[var(--icon-muted)] mb-2">
        Keep this window open. If it&apos;s closed partway, nothing is lost — just run it again to finish.
      </p>
      <button
        onClick={onCancel}
        disabled={cancelling}
        className="text-xs py-1.5 px-2 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)] disabled:opacity-50"
      >
        {cancelling ? 'Stopping after the current item…' : 'Stop'}
      </button>
    </div>
  )
}

function FailureList({ outcome }: { outcome: LifecycleOutcome }) {
  const failed = outcome.result.failed
  if (failed.length === 0) return null
  return (
    <Callout tone="danger">
      <p className="mb-1">
        {plural(failed.length, 'item')} could not be converted and {failed.length === 1 ? 'was' : 'were'} left exactly as{' '}
        {failed.length === 1 ? 'it was' : 'they were'}:
      </p>
      <ul className="list-disc pl-4 space-y-0.5 max-h-28 overflow-y-auto">
        {failed.slice(0, 20).map((f) => (
          <li key={`${f.kind}:${f.label}`}>
            <span className="font-mono">{f.label}</span> — {f.reason}
          </li>
        ))}
        {failed.length > 20 && <li>…and {failed.length - 20} more</li>}
      </ul>
    </Callout>
  )
}

// ---------------------------------------------------------------------------
// Enrollment — also hosts "finish a half-finished disable"
// ---------------------------------------------------------------------------

type Step = 'idle' | 'intro' | 'running' | 'finished'

export function EnrollmentSection() {
  const vault = useVaultStore((s) => s.vault)
  const resuming = vault?.enrollment.state === 'running' && vault.enrollment.direction === 'decrypting'
  if (!vault || vault.enrollment.state !== 'running') return null
  return resuming ? <ResumeDisable /> : <EnrollWizard />
}

function EnrollWizard() {
  const [step, setStep] = useState<Step>('idle')
  const [scan, setScan] = useState<VaultScan | null>(null)
  const [blockers, setBlockers] = useState<string[]>([])
  const [keys, setKeys] = useState<string[]>([])
  const [backedUp, setBackedUp] = useState(false)
  const [purgeRecycle, setPurgeRecycle] = useState(false)
  const [progress, setProgress] = useState<Progress | null>(null)
  const [outcome, setOutcome] = useState<LifecycleOutcome | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [cancelling, setCancelling] = useState(false)
  const abortRef = useRef<AbortController | null>(null)

  const refresh = useCallback(async () => {
    setError(null)
    try {
      setBlockers(assessPreflight(await gatherPreflight()))
      setScan(await fetchVaultScan())
      const res = await fetch('/api/keys', { cache: 'no-store' })
      if (res.ok) {
        const { keys: list } = (await res.json()) as { keys: { label: string; revoked?: boolean }[] }
        setKeys(list.filter((k) => !k.revoked).map((k) => k.label))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to check your vault')
    }
  }, [])

  useEffect(() => {
    if (step === 'intro') void refresh()
  }, [step, refresh])

  async function start() {
    setStep('running')
    setError(null)
    setCancelling(false)
    const controller = new AbortController()
    abortRef.current = controller
    try {
      const result = await runEncryptionEnrollment({
        purgeRecycle,
        signal: controller.signal,
        onProgress: setProgress,
      })
      if (result.vault) useVaultStore.setState({ vault: result.vault })
      setOutcome(result)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Encryption failed')
    } finally {
      abortRef.current = null
      setStep('finished')
    }
  }

  const toEncrypt = scan ? scan.plaintextNotes + (purgeRecycle ? 0 : scan.plaintextRecycle) : 0
  // A brand-new vault has nothing to lose, so don't ask for a backup of nothing.
  const nothingToConvert = scan !== null && scan.plaintextNotes === 0 && scan.plaintextRecycle === 0 && scan.plaintextMedia === 0 && (scan.plaintextPluginData ?? 0) === 0
  const canStart = (backedUp || nothingToConvert) && blockers.length === 0 && scan !== null

  return (
    <div className="pt-3 pb-3 mb-1 border-b border-[var(--border)]">
      <Heading>Encrypt existing notes</Heading>

      {step === 'idle' && (
        <>
          <Callout tone="warning">
            <strong>Your existing notes aren&apos;t encrypted yet.</strong> Only notes created or saved since you set up
            your vault are. Finish the job to protect the rest.
          </Callout>
          <button
            onClick={() => setStep('intro')}
            className="flex items-center gap-1.5 text-xs py-1.5 px-2 rounded-sm bg-[var(--accent)] text-[var(--accent-fg)]"
          >
            <LockKeyhole size={12} /> Encrypt existing notes…
          </button>
        </>
      )}

      {step === 'intro' && (
        <>
          {error && <Callout tone="danger">{error}</Callout>}
          <Blockers items={blockers} onRecheck={refresh} />

          <p className="text-xs mb-2">
            {scan
              ? `This will encrypt ${plural(scan.plaintextNotes, 'note')}${
                  scan.plaintextRecycle && !purgeRecycle ? `, ${plural(scan.plaintextRecycle, 'deleted note')}` : ''
                }${scan.plaintextMedia ? ` and ${plural(scan.plaintextMedia, 'attachment')}` : ''}. Names and modified times are kept.`
              : 'Checking what needs encrypting…'}
          </p>

          {scan && scan.plaintextRecycle > 0 && (
            <label className="flex items-start gap-2 mb-2 text-xs cursor-pointer">
              <input type="checkbox" checked={purgeRecycle} onChange={(e) => setPurgeRecycle(e.target.checked)} className="mt-0.5" />
              <span>
                Permanently delete the {plural(scan.plaintextRecycle, 'note')} in the recycle bin instead of encrypting
                them.
              </span>
            </label>
          )}

          {keys.length > 0 && (
            <Callout tone="warning">
              <p>
                <strong>{plural(keys.length, 'API key')} will stop being able to read your notes:</strong>{' '}
                {keys.slice(0, 5).join(', ')}
                {keys.length > 5 ? '…' : ''}. Create new keys afterwards (Settings → Manage API Keys) and update the CLI.
              </p>
            </Callout>
          )}

          <Callout tone="warning">
            <p className="mb-1">
              <strong>What this can&apos;t do.</strong> Your notes were stored as readable files until now. Encrypting
              rewrites them, but the old readable bytes can survive in unused disk space on your server — especially on SD
              cards/SSDs and copy-on-write filesystems. Only full-disk encryption, or starting a fresh vault and deleting
              the old folder, fully removes them.
            </p>
            <p>
              Published posts and share links stay public and unencrypted by design, and any attachment that can&apos;t be
              converted is reported and left as it was.
            </p>
          </Callout>

          {!nothingToConvert && <BackupBlock confirmed={backedUp} onConfirmed={setBackedUp} />}

          <div className="flex gap-2">
            <button
              onClick={() => setStep('idle')}
              className="flex-1 text-xs py-1.5 px-2 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)]"
            >
              Cancel
            </button>
            <button
              onClick={start}
              disabled={!canStart}
              className="flex-1 flex items-center justify-center gap-1.5 text-xs py-1.5 px-2 rounded-sm bg-[var(--accent)] text-[var(--accent-fg)] disabled:opacity-50"
            >
              <LockKeyhole size={12} /> Encrypt {toEncrypt > 0 ? plural(toEncrypt, 'note') : 'now'}
            </button>
          </div>
        </>
      )}

      {step === 'running' && (
        <ProgressView
          progress={progress}
          cancelling={cancelling}
          onCancel={() => {
            setCancelling(true)
            abortRef.current?.abort()
          }}
        />
      )}

      {step === 'finished' && (
        <>
          {error && <Callout tone="danger">{error}</Callout>}
          {outcome?.completed ? (
            <>
              <p className="text-xs text-accent flex items-start gap-1.5 mb-2">
                <Check size={14} className="shrink-0 mt-px" />
                <span>
                  Done — {plural(outcome.result.converted.note, 'note')}
                  {outcome.result.converted.recycle ? `, ${plural(outcome.result.converted.recycle, 'deleted note')}` : ''}
                  {outcome.result.converted['plugin-data'] ? `, ${plural(outcome.result.converted['plugin-data'], 'plugin value')}` : ''}
                  {outcome.result.converted.attachment ? ` and ${plural(outcome.result.converted.attachment, 'attachment')}` : ''}{' '}
                  encrypted. Your vault is now fully encrypted, and the server will refuse unencrypted notes.
                </span>
              </p>
              <FailureList outcome={outcome} />
            </>
          ) : outcome ? (
            <>
              <Callout tone="warning">
                {outcome.result.aborted
                  ? 'Stopped before finishing. Nothing is lost — your vault works normally, and running this again continues where it left off.'
                  : 'Some notes could not be encrypted, so your vault is not marked fully encrypted yet. Everything still works; fix the problem below and run it again.'}
              </Callout>
              <FailureList outcome={outcome} />
              <button
                onClick={() => {
                  setOutcome(null)
                  setProgress(null)
                  setStep('intro')
                }}
                className="text-xs py-1.5 px-2 rounded-sm bg-[var(--accent)] text-[var(--accent-fg)]"
              >
                Run again
              </button>
            </>
          ) : (
            <button
              onClick={() => setStep('intro')}
              className="text-xs py-1.5 px-2 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)]"
            >
              Back
            </button>
          )}
        </>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Disable encryption
// ---------------------------------------------------------------------------

/** Shown at the bottom of Vault Security once a vault is fully encrypted. */
export function DisableSection() {
  const vault = useVaultStore((s) => s.vault)
  const status = useVaultStore((s) => s.status)
  if (!vault && status === 'no-vault') {
    return (
      <div className="pt-3 border-t border-[var(--border)]">
        <Heading>Encryption</Heading>
        <p className="text-xs text-accent flex items-start gap-1.5">
          <Check size={14} className="shrink-0 mt-px" /> Encryption is off. Your notes are stored as plain files.
        </p>
      </div>
    )
  }
  if (!vault || vault.enrollment.state !== 'done') return null
  return <DisableWizard />
}

function DisableWizard() {
  const vault = useVaultStore((s) => s.vault)!
  const finishDisable = useVaultStore((s) => s.finishDisable)
  const [step, setStep] = useState<Step>('idle')
  const [scan, setScan] = useState<VaultScan | null>(null)
  const [blockers, setBlockers] = useState<string[]>([])
  const [backedUp, setBackedUp] = useState(false)
  const [password, setPassword] = useState('')
  const [progress, setProgress] = useState<Progress | null>(null)
  const [outcome, setOutcome] = useState<LifecycleOutcome | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [cancelling, setCancelling] = useState(false)
  const abortRef = useRef<AbortController | null>(null)

  const refresh = useCallback(async () => {
    setError(null)
    try {
      setBlockers(assessPreflight(await gatherPreflight()))
      setScan(await fetchVaultScan())
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to check your vault')
    }
  }, [])

  useEffect(() => {
    if (step === 'intro') void refresh()
  }, [step, refresh])

  // An email/password account signs in with a key derived from the vault's own
  // salt, so there would be no way to sign in to it once the vault is gone.
  if (vault.kekSource === 'login-password') {
    return (
      <div className="pt-3 border-t border-[var(--border)]">
        <Heading>Disable encryption</Heading>
        <p className="text-[11px] text-[var(--icon-muted)]">
          Not available for email/password accounts: your password is also how you sign in, and signing in depends on the
          vault. To stop using encryption, export a backup and create a new account.
        </p>
      </div>
    )
  }

  async function start() {
    setError(null)
    try {
      await keyring.verifyVaultPassword(password, vault)
    } catch (err) {
      setError(err instanceof keyring.WrongPasswordError ? 'Incorrect Vault Password' : err instanceof Error ? err.message : 'Failed')
      return
    }
    setStep('running')
    setCancelling(false)
    const controller = new AbortController()
    abortRef.current = controller
    try {
      const result = await runDisableEncryption({ signal: controller.signal, onProgress: setProgress })
      if (result.completed) {
        await finishDisable()
      } else if (result.vault) {
        useVaultStore.setState({ vault: result.vault })
      }
      setOutcome(result)
      setPassword('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Disabling encryption failed')
      // The vault may now be marked as decrypting — pick that up so the UI offers to resume.
      try {
        const fresh = await fetchVault()
        if (fresh) useVaultStore.setState({ vault: fresh })
      } catch {
        /* leave state as is */
      }
    } finally {
      abortRef.current = null
      setStep('finished')
    }
  }

  const canStart = backedUp && blockers.length === 0 && password.length > 0 && scan !== null

  return (
    <div className="pt-3 border-t border-[var(--border)]">
      <Heading>Disable encryption</Heading>

      {step === 'idle' && (
        <>
          <p className="text-[11px] text-[var(--icon-muted)] mb-2">
            Decrypts every note and attachment back into plain files and removes your Vault Key. Reversible only by
            setting up a new vault.
          </p>
          <button
            onClick={() => setStep('intro')}
            className="flex items-center gap-1.5 text-xs py-1.5 px-2 rounded-sm border border-danger/40 text-danger hover:bg-danger/10"
          >
            <ShieldOff size={12} /> Disable encryption…
          </button>
        </>
      )}

      {step === 'intro' && (
        <>
          {error && <Callout tone="danger">{error}</Callout>}
          <Blockers items={blockers} onRecheck={refresh} />
          <Callout tone="warning">
            <p className="mb-1">
              <strong>After this, your notes are readable by anyone with access to your server&apos;s files</strong> —
              including its backups, and including whoever runs it. Encrypted copies already made (old backups, other
              devices&apos; caches) are unaffected but become unreadable once the key is removed.
            </p>
            <p>
              {scan
                ? `${plural(scan.envelopeNotes, 'note')}${scan.envelopeRecycle ? `, ${plural(scan.envelopeRecycle, 'deleted note')}` : ''}${
                    scan.envelopePluginData ? `, ${plural(scan.envelopePluginData, 'plugin value')}` : ''
                  }${
                    scan.encryptedMedia ? ` and ${plural(scan.encryptedMedia, 'attachment')}` : ''
                  } will be decrypted. A note with no header gets the standard date/source header added when it is written back.`
                : 'Checking…'}
            </p>
          </Callout>

          <BackupBlock confirmed={backedUp} onConfirmed={setBackedUp} />

          <PasswordField
            value={password}
            onChange={setPassword}
            placeholder="Confirm your Vault Password"
            autoComplete="current-password"
            name="current-password"
            className="w-full mb-2 bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-sm pl-2 pr-9 py-1.5"
          />
          <div className="flex gap-2">
            <button
              onClick={() => {
                setStep('idle')
                setPassword('')
              }}
              className="flex-1 text-xs py-1.5 px-2 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)]"
            >
              Keep encryption
            </button>
            <button
              onClick={start}
              disabled={!canStart}
              className="flex-1 flex items-center justify-center gap-1.5 text-xs py-1.5 px-2 rounded-sm bg-danger text-white disabled:opacity-50"
            >
              <ShieldOff size={12} /> Decrypt and disable
            </button>
          </div>
        </>
      )}

      {step === 'running' && (
        <ProgressView
          progress={progress}
          cancelling={cancelling}
          onCancel={() => {
            setCancelling(true)
            abortRef.current?.abort()
          }}
        />
      )}

      {step === 'finished' && <DisableFinished outcome={outcome} error={error} />}
    </div>
  )
}

function DisableFinished({ outcome, error }: { outcome: LifecycleOutcome | null; error: string | null }) {
  if (outcome?.completed) {
    return (
      <p className="text-xs text-accent flex items-start gap-1.5">
        <ShieldCheck size={14} className="shrink-0 mt-px" />
        <span>
          Encryption is off. {plural(outcome.result.converted.note, 'note')} decrypted and your Vault Key removed.
        </span>
      </p>
    )
  }
  return (
    <>
      {error && <Callout tone="danger">{error}</Callout>}
      <Callout tone="warning">
        {outcome?.result.aborted
          ? 'Stopped before finishing. Your vault still works; the rest of this page will offer to finish or undo.'
          : 'Encryption could not be fully disabled, so your Vault Key was kept and nothing is lost. Close and reopen this page to finish or undo.'}
      </Callout>
      {outcome && <FailureList outcome={outcome} />}
    </>
  )
}

/** A disable that didn't finish: offer to finish it, or to go back to a fully encrypted vault. */
function ResumeDisable() {
  const vault = useVaultStore((s) => s.vault)!
  const finishDisable = useVaultStore((s) => s.finishDisable)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [progress, setProgress] = useState<Progress | null>(null)
  const [outcome, setOutcome] = useState<LifecycleOutcome | null>(null)

  async function finish() {
    setError(null)
    try {
      await keyring.verifyVaultPassword(password, vault)
    } catch (err) {
      setError(err instanceof keyring.WrongPasswordError ? 'Incorrect Vault Password' : err instanceof Error ? err.message : 'Failed')
      return
    }
    setBusy(true)
    try {
      const result = await runDisableEncryption({ onProgress: setProgress })
      if (result.completed) await finishDisable()
      else if (result.vault) useVaultStore.setState({ vault: result.vault })
      setOutcome(result)
      setPassword('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed')
    } finally {
      setBusy(false)
    }
  }

  async function undo() {
    setBusy(true)
    setError(null)
    try {
      useVaultStore.setState({ vault: await abortDisableEncryption() })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed')
    } finally {
      setBusy(false)
    }
  }

  if (outcome?.completed) return <DisableFinished outcome={outcome} error={null} />

  return (
    <div className="pt-3 pb-3 mb-1 border-b border-[var(--border)]">
      <Heading>Disable encryption — unfinished</Heading>
      <Callout tone="warning">
        Turning encryption off was interrupted. Your notes are a mix of encrypted and plain, and everything still works.
        Finish disabling, or go back to a fully encrypted vault.
      </Callout>
      {error && <Callout tone="danger">{error}</Callout>}
      {outcome && <FailureList outcome={outcome} />}
      {busy ? (
        <ProgressView progress={progress} cancelling={false} onCancel={() => {}} />
      ) : (
        <>
          <PasswordField
            value={password}
            onChange={setPassword}
            placeholder="Confirm your Vault Password"
            autoComplete="current-password"
            name="current-password"
            className="w-full mb-2 bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-sm pl-2 pr-9 py-1.5"
          />
          <div className="flex gap-2">
            <button
              onClick={undo}
              className="flex-1 text-xs py-1.5 px-2 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)]"
            >
              Keep encryption
            </button>
            <button
              onClick={finish}
              disabled={!password}
              className="flex-1 text-xs py-1.5 px-2 rounded-sm bg-danger text-white disabled:opacity-50"
            >
              Finish disabling
            </button>
          </div>
        </>
      )}
    </div>
  )
}
