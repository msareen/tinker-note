'use client'

/**
 * Blocks `<AppShell/>` from mounting until the vault is unlocked.
 *
 * This is the one place in the app above `useAppShellCore` — see
 * `app/editor/page.tsx`, which renders this before its `activeTabPath`
 * restore — so it also gates `useFileTree`'s and `useSyncLoop`'s
 * unconditional mount-time fetches. Rendering `children` at all is the whole
 * gate: nothing downstream needs to check lock state itself.
 *
 * Follows the store-driven, always-mounted shape of
 * `components/ui/ConflictDialog.tsx`, and borrows its full-page card chrome
 * from `components/login/LoginClient.tsx` (there is nothing to dim behind
 * this gate — it replaces the page, it doesn't overlay it).
 */

import { useEffect, useState } from 'react'
import { useCapabilities } from '@/lib/backend/context'
import QRCode from 'react-qr-code'
import { AlertTriangle, Check, Copy, Eye, EyeOff, KeyRound, Loader2, Lock, ShieldCheck, Smartphone } from 'lucide-react'
import { useVaultStore } from '@/store/vaultStore'
import { getOrCreateDeviceIdentity } from '@/lib/crypto/device'
import { encodePairingCode } from '@/lib/crypto/devicePairing'

const MIN_PASSWORD_LENGTH = 12

export function GateShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] text-[var(--fg)] px-4 py-6">
      <div className="anim-pop w-full max-w-[420px] bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-2xl overflow-hidden text-center shadow-[0_20px_50px_rgba(0,0,0,0.25)]">
        <div className="h-1 w-full bg-gradient-to-r from-[#7c5cf5] via-[#4f8bf9] to-[#f5a623]" />
        <div className="px-7 py-7">{children}</div>
      </div>
    </div>
  )
}

function ErrorBanner({ message }: { message: string }) {
  return (
    <div className="mb-4 p-2.5 rounded-lg bg-danger/10 border border-danger/30 text-danger text-xs text-left flex items-start gap-2">
      <AlertTriangle size={14} className="mt-0.5 shrink-0" />
      <span>{message}</span>
    </div>
  )
}

/** Shown wherever a Vault Password can be set/changed — this is the one
 * warning in the whole flow that actually matters: there is no server-side
 * reset, by design (that's what makes the vault zero-knowledge), so a lost
 * password AND a lost/never-saved recovery key together mean the notes are
 * gone forever. Deliberately its own visually distinct banner, not folded
 * into the surrounding muted paragraph text, per an explicit request that
 * this be a warning, not a footnote.
 *
 * `lead` overrides only the opening sentence, because the same consequence is
 * reached two different ways. Where encryption is a choice (`CreateVaultForm`
 * below, on the Google path), the default announces what the user is about to
 * turn on. On `/register` it isn't a choice — a password account derives its
 * login salt from `.vault.json`, so it is encrypted from birth — and an
 * announcement there reads like an opt-in prompt with no opt-out. The
 * consequence itself never varies. */
export function NoRecoveryWarning({ lead }: { lead?: string }) {
  return (
    <div className="mb-4 p-2.5 rounded-lg bg-warning/10 border border-warning/30 text-left flex items-start gap-2">
      <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warning" />
      <span className="text-xs text-[var(--fg)]">
        <strong>{lead ?? 'This is end-to-end encryption.'}</strong> Save your recovery key and
        remember this password. If you lose both, your notes cannot be recovered — not by you, not
        by us. There is no password reset.
      </span>
    </div>
  )
}

/** A password input with a show/hide toggle. The toggle button is
 * `tabIndex={-1}` so it never steals focus order from the surrounding form's
 * Tab sequence.
 *
 * `autoComplete`/`name` matter beyond convenience here: without the right
 * WHATWG token (`current-password` vs `new-password`), Bitwarden and other
 * password managers either don't offer to fill/save at all or guess wrong
 * (e.g. suggesting a save prompt on a login field). Every call site should
 * pass one explicitly rather than relying on the `new-password` default. */
export function PasswordField({
  value,
  onChange,
  placeholder,
  autoFocus,
  required,
  className,
  autoComplete = 'new-password',
  name,
  id,
}: {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  autoFocus?: boolean
  required?: boolean
  className?: string
  autoComplete?: 'new-password' | 'current-password'
  name?: string
  id?: string
}) {
  const [visible, setVisible] = useState(false)
  return (
    <div className="relative">
      <input
        type={visible ? 'text' : 'password'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoFocus={autoFocus}
        required={required}
        placeholder={placeholder}
        autoComplete={autoComplete}
        name={name ?? autoComplete}
        id={id ?? name ?? autoComplete}
        className={
          className ??
          'w-full bg-[var(--bg)] border border-[var(--border)] rounded-lg pl-3 pr-9 py-2 text-sm focus:outline-hidden focus:border-[var(--accent)]'
        }
      />
      <button
        type="button"
        tabIndex={-1}
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? 'Hide password' : 'Show password'}
        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--icon-muted)] hover:text-[var(--fg)]"
      >
        {visible ? <EyeOff size={14} /> : <Eye size={14} />}
      </button>
    </div>
  )
}

function CreateVaultForm() {
  const { createVault, skipVaultCreation, error, clearError } = useVaultStore()
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [skipping, setSkipping] = useState(false)

  const tooShort = password.length > 0 && password.length < MIN_PASSWORD_LENGTH
  const mismatch = confirm.length > 0 && password !== confirm
  const canSubmit = password.length >= MIN_PASSWORD_LENGTH && password === confirm && !submitting

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!canSubmit) return
    setSubmitting(true)
    try {
      await createVault(password)
      // The recovery-key reveal is driven by the store's `pendingNotice`
      // (see its doc comment) — UnlockGate renders it directly rather than
      // this component, since by the time createVault() resolves, `status`
      // may already be 'unlocked' and this component already unmounted.
    } catch {
      // store.error already carries the message; nothing further to do here.
    } finally {
      setSubmitting(false)
    }
  }

  async function handleSkip() {
    setSkipping(true)
    try {
      await skipVaultCreation()
    } finally {
      setSkipping(false)
    }
  }

  return (
    <>
      <ShieldCheck size={28} className="mx-auto mb-3 text-[var(--accent)]" />
      <h1 className="text-lg font-semibold mb-1">Create your vault</h1>
      <p className="text-xs text-[var(--muted)] mb-5">
        Choose a Vault Password. It encrypts your notes on this device before they ever reach the
        server — the server never sees it and <strong>cannot recover it for you</strong>. Only a
        printed recovery key (shown once, right after this) can.
      </p>

      <NoRecoveryWarning />

      {error && <ErrorBanner message={error} />}

      <form onSubmit={handleSubmit} className="text-left flex flex-col gap-3">
        <div>
          <label className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-1">
            Vault Password
          </label>
          <PasswordField
            value={password}
            onChange={(v) => {
              setPassword(v)
              if (error) clearError()
            }}
            autoFocus
            autoComplete="new-password"
            name="new-password"
          />
          {tooShort && (
            <p className="text-[11px] text-warning mt-1">At least {MIN_PASSWORD_LENGTH} characters.</p>
          )}
        </div>
        <div>
          <label className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-1">
            Confirm
          </label>
          <PasswordField
            value={confirm}
            onChange={(v) => {
              setConfirm(v)
              if (error) clearError()
            }}
            autoComplete="new-password"
            name="new-password-confirm"
          />
          {mismatch && <p className="text-[11px] text-danger mt-1">Passwords don&apos;t match.</p>}
        </div>
        <button
          type="submit"
          disabled={!canSubmit}
          className="mt-1 flex items-center justify-center gap-2 w-full py-2.5 rounded-lg bg-[var(--accent)] text-[var(--accent-fg)] font-medium text-sm hover:opacity-90 disabled:opacity-50 transition-opacity"
        >
          {submitting ? <Loader2 size={14} className="animate-spin" /> : <Lock size={14} />}
          {submitting ? 'Creating…' : 'Create vault'}
        </button>
      </form>

      <button
        onClick={handleSkip}
        disabled={skipping || submitting}
        className="mt-3 w-full text-xs text-[var(--muted)] hover:text-[var(--fg)] disabled:opacity-50 transition-colors"
      >
        {skipping ? 'Skipping…' : 'Not now — keep using notes without encryption'}
      </button>
      <p className="mt-2 text-[10px] text-[var(--muted)]">
        You can enable encryption later from Settings.
      </p>
    </>
  )
}

export function RecoveryReveal({
  recoveryKey,
  onContinue,
  serverManaged = false,
}: {
  recoveryKey: string
  /** The vault is server-managed: an admin reset exists too, so the key isn't the *only* way back. */
  serverManaged?: boolean
  /**
   * Called instead of the default self-hiding behavior — used by
   * `components/register/RegisterClient.tsx`, which has its own next step
   * (auto sign-in + redirect) rather than "let the parent's other state show
   * through underneath", which is what the vault-creation-in-place case
   * (`CreateVaultForm` above) wants.
   */
  onContinue?: () => void
}) {
  const [confirmed, setConfirmed] = useState(false)
  const [copied, setCopied] = useState(false)
  // Once this reveal has been shown and dismissed, the vault is already
  // unlocked (createVault leaves the session unlocked) — dismissing just
  // stops rendering this screen so the store's 'unlocked' status shows
  // through underneath. Only relevant when onContinue isn't provided.
  const [dismissed, setDismissed] = useState(false)

  async function copy() {
    try {
      await navigator.clipboard.writeText(recoveryKey)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      /* clipboard unavailable — the key is still selectable/printable manually */
    }
  }

  if (dismissed) return null

  return (
    <>
      <KeyRound size={28} className="mx-auto mb-3 text-[var(--accent)]" />
      <h1 className="text-lg font-semibold mb-1">Save your recovery key</h1>
      <p className="text-xs text-[var(--muted)] mb-4">
        {serverManaged ? (
          <>
            Your way back in if you forget your password and can&apos;t reach the server admin, who
            can also reset it for a server-managed vault. It will not be shown again.
          </>
        ) : (
          <>
            This is the <strong>only</strong> way back into your vault if you forget your Vault
            Password. It will not be shown again, and there is no server-side reset — that&apos;s
            what makes the vault zero-knowledge.
          </>
        )}
      </p>

      <div className="mb-3">
        <div className="flex items-center justify-between mb-1">
          <span className="text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)]">
            Recovery key
          </span>
          <button
            onClick={copy}
            className="flex items-center gap-1 text-xs px-2 py-1 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)]"
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
        <pre className="bg-[var(--bg)] border border-[var(--border)] rounded-lg p-3 text-xs font-mono overflow-x-auto whitespace-pre-wrap break-all text-left select-all">
          {recoveryKey}
        </pre>
      </div>

      <label className="flex items-start gap-2 text-left text-xs text-[var(--muted)] mb-4 cursor-pointer">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(e) => setConfirmed(e.target.checked)}
          className="mt-0.5"
        />
        I&apos;ve saved this recovery key somewhere safe.
      </label>

      <button
        onClick={() => (onContinue ? onContinue() : setDismissed(true))}
        disabled={!confirmed}
        className="w-full py-2.5 rounded-lg bg-[var(--accent)] text-[var(--accent-fg)] font-medium text-sm hover:opacity-90 disabled:opacity-50 transition-opacity"
      >
        Continue
      </button>
    </>
  )
}

export function RecoveryDoneNotice({ kekSource, onDismiss }: { kekSource: string | undefined; onDismiss: () => void }) {
  return (
    <>
      <ShieldCheck size={28} className="mx-auto mb-3 text-[var(--accent)]" />
      <h1 className="text-lg font-semibold mb-1">Vault Password reset</h1>
      <p className="text-xs text-[var(--muted)] mb-4">
        Your vault is unlocked with the new password you just set.
      </p>
      {kekSource === 'login-password' && (
        <p className="text-xs text-[var(--muted)] mb-4">
          This is also your new login password — use it the next time you sign in.
        </p>
      )}
      <button
        onClick={onDismiss}
        className="w-full py-2.5 rounded-lg bg-[var(--accent)] text-[var(--accent-fg)] font-medium text-sm hover:opacity-90 transition-opacity"
      >
        Continue
      </button>
    </>
  )
}

/**
 * The "waiting to be trusted" side of manual device pairing — shown on a
 * locked device that has no wrap of its own yet. Generates (and persists)
 * this browser's device identity, displays a pairing code an already-
 * unlocked device can enter via Settings → Devices → "Add a device", then
 * lets the user re-check once that's done. See `lib/crypto/devicePairing.ts`'s
 * module doc for why this is copy/paste rather than a camera QR scan.
 */
function PairingOfferPanel() {
  const checkVault = useVaultStore((s) => s.checkVault)
  const [code, setCode] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [checking, setChecking] = useState(false)

  useEffect(() => {
    getOrCreateDeviceIdentity().then((identity) => {
      setCode(encodePairingCode({ deviceId: identity.deviceId, publicKey: identity.publicKey }))
    })
  }, [])

  async function copy() {
    if (!code) return
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      /* clipboard unavailable — the code is still selectable manually */
    }
  }

  async function recheck() {
    setChecking(true)
    try {
      await checkVault()
    } finally {
      setChecking(false)
    }
  }

  if (!code) return null

  return (
    <div className="mt-5 pt-4 border-t border-[var(--border)] text-left">
      <p className="text-xs text-[var(--muted)] mb-3">
        Or add this device from one that&apos;s already unlocked: open Settings → Devices there and
        enter this code.
      </p>
      <div className="bg-white p-2 rounded-lg w-fit mx-auto mb-3">
        <QRCode value={code} size={120} />
      </div>
      <div className="flex items-center gap-2 mb-3">
        <code className="flex-1 text-[11px] bg-[var(--bg)] border border-[var(--border)] rounded-sm px-2 py-1.5 break-all">
          {code}
        </code>
        <button
          onClick={copy}
          className="shrink-0 flex items-center gap-1 text-xs px-2 py-1.5 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)]"
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
        </button>
      </div>
      <button
        onClick={recheck}
        disabled={checking}
        className="w-full flex items-center justify-center gap-2 py-2 rounded-lg border border-[var(--border)] hover:bg-[var(--tab-hover)] text-xs disabled:opacity-50"
      >
        {checking ? <Loader2 size={12} className="animate-spin" /> : <Smartphone size={12} />}
        {checking ? 'Checking…' : "I've added it — check again"}
      </button>
    </div>
  )
}

function UnlockForm({ unlocking }: { unlocking: boolean }) {
  const { unlock, unlockAndTrustDevice, unlockWithRecovery, recoverAndSetPassword, error, clearError } =
    useVaultStore()
  const [mode, setMode] = useState<'password' | 'recovery'>('password')
  const [value, setValue] = useState('')
  const [trustDevice, setTrustDevice] = useState(false)
  const [newPassword, setNewPassword] = useState('')
  const [confirmNewPassword, setConfirmNewPassword] = useState('')

  const recoveryMismatch = confirmNewPassword.length > 0 && newPassword !== confirmNewPassword
  const recoveryTooShort = newPassword.length > 0 && newPassword.length < MIN_PASSWORD_LENGTH
  const canSubmitRecovery =
    value.length > 0 && newPassword.length >= MIN_PASSWORD_LENGTH && newPassword === confirmNewPassword

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (unlocking) return
    if (mode === 'password') {
      if (!value) return
      if (trustDevice) await unlockAndTrustDevice(value)
      else await unlock(value)
    } else {
      if (!canSubmitRecovery) return
      // Collected together, not sequentially: unlockWithRecoveryKeyAndSetPassword
      // is the one call that atomically unwraps VK and rewraps it under the
      // new password, so there is no window where recovery alone would leave
      // the old (possibly-compromised) password still valid — see
      // keyring.ts's doc comment and design.md §3f. The confirmation screen
      // itself is driven by the store's `pendingNotice`, rendered by
      // UnlockGate directly — see CreateVaultForm's comment for why.
      await recoverAndSetPassword(value, newPassword)
    }
  }

  return (
    <>
      <Lock size={28} className="mx-auto mb-3 text-[var(--accent)]" />
      <h1 className="text-lg font-semibold mb-1">Unlock your vault</h1>
      <p className="text-xs text-[var(--muted)] mb-5">
        {mode === 'password'
          ? 'Enter your Vault Password to decrypt your notes on this device.'
          : 'Recovery replaces your Vault Password — enter your recovery key and choose a new one together.'}
      </p>

      {mode === 'recovery' && <NoRecoveryWarning />}

      {error && <ErrorBanner message={error} />}

      <form onSubmit={handleSubmit} className="text-left flex flex-col gap-3">
        {mode === 'password' ? (
          <PasswordField
            value={value}
            onChange={(v) => {
              setValue(v)
              if (error) clearError()
            }}
            autoFocus
            placeholder="Vault Password"
            autoComplete="current-password"
            name="current-password"
            className="w-full bg-[var(--bg)] border border-[var(--border)] rounded-lg pl-3 pr-9 py-2 text-sm font-mono focus:outline-hidden focus:border-[var(--accent)]"
          />
        ) : (
          <input
            type="text"
            value={value}
            onChange={(e) => {
              setValue(e.target.value)
              if (error) clearError()
            }}
            autoFocus
            placeholder="XXXX-XXXX-XXXX-…"
            className="w-full bg-[var(--bg)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm font-mono focus:outline-hidden focus:border-[var(--accent)]"
          />
        )}

        {mode === 'password' ? (
          <label className="flex items-center gap-2 text-xs text-[var(--muted)] cursor-pointer">
            <input type="checkbox" checked={trustDevice} onChange={(e) => setTrustDevice(e.target.checked)} />
            Remember this device — skip the password next time
          </label>
        ) : (
          <>
            <PasswordField
              value={newPassword}
              onChange={(v) => {
                setNewPassword(v)
                if (error) clearError()
              }}
              placeholder="New Vault Password"
              autoComplete="new-password"
              name="new-password"
            />
            {recoveryTooShort && (
              <p className="text-[11px] text-warning">At least {MIN_PASSWORD_LENGTH} characters.</p>
            )}
            <PasswordField
              value={confirmNewPassword}
              onChange={setConfirmNewPassword}
              placeholder="Confirm new password"
              autoComplete="new-password"
              name="new-password-confirm"
            />
            {recoveryMismatch && <p className="text-[11px] text-danger">Passwords don&apos;t match.</p>}
          </>
        )}

        <button
          type="submit"
          disabled={unlocking || (mode === 'password' ? !value : !canSubmitRecovery)}
          className="flex items-center justify-center gap-2 w-full py-2.5 rounded-lg bg-[var(--accent)] text-[var(--accent-fg)] font-medium text-sm hover:opacity-90 disabled:opacity-50 transition-opacity"
        >
          {unlocking ? <Loader2 size={14} className="animate-spin" /> : <Lock size={14} />}
          {unlocking ? 'Unlocking…' : mode === 'password' ? 'Unlock' : 'Reset & unlock'}
        </button>
      </form>

      <button
        onClick={() => {
          setMode(mode === 'password' ? 'recovery' : 'password')
          setValue('')
          setNewPassword('')
          setConfirmNewPassword('')
          clearError()
        }}
        className="mt-4 text-xs text-[var(--accent)] hover:underline"
      >
        {mode === 'password' ? 'Use recovery key instead' : 'Use Vault Password instead'}
      </button>

      {mode === 'password' && <PairingOfferPanel />}
    </>
  )
}

/**
 * Wraps the app in the vault gate, unless the active backend has no vault
 * (Local mode): then the editor mounts directly, with no session, keyring or
 * unlock screen.
 */
export default function UnlockGate({ children }: { children: React.ReactNode }) {
  const caps = useCapabilities()
  if (!caps.vault) return <>{children}</>
  return <ConnectedUnlockGate>{children}</ConnectedUnlockGate>
}

function ConnectedUnlockGate({ children }: { children: React.ReactNode }) {
  const status = useVaultStore((s) => s.status)
  const error = useVaultStore((s) => s.error)
  const checkVault = useVaultStore((s) => s.checkVault)
  const pendingNotice = useVaultStore((s) => s.pendingNotice)
  const dismissPendingNotice = useVaultStore((s) => s.dismissPendingNotice)
  const vault = useVaultStore((s) => s.vault)
  const vaultSkipped = useVaultStore((s) => s.vaultSkipped)

  useEffect(() => {
    checkVault()
  }, [checkVault])

  // Checked before the plain 'unlocked' -> children branch below, even
  // though pendingNotice can only be non-null once status is already
  // 'unlocked' — see PendingNotice's doc comment in store/vaultStore.ts for
  // why this can't be folded into that branch's own condition safely.
  if (pendingNotice?.kind === 'recovery-key' && pendingNotice.recoveryKey) {
    return (
      <GateShell>
        <RecoveryReveal recoveryKey={pendingNotice.recoveryKey} onContinue={dismissPendingNotice} />
      </GateShell>
    )
  }
  if (pendingNotice?.kind === 'recovery-done') {
    return (
      <GateShell>
        <RecoveryDoneNotice kekSource={vault?.kekSource} onDismiss={dismissPendingNotice} />
      </GateShell>
    )
  }

  if (status === 'unlocked') return <>{children}</>

  // No vault, and the user has explicitly declined creating one (persisted
  // per-account — see lib/appState.ts). Render the app exactly as it always
  // worked, same as any other plaintext-vault account. Settings' "Enable
  // encryption" reverses this via resetVaultSkip, which brings CreateVaultForm
  // back on the next render.
  if (status === 'no-vault' && vaultSkipped) return <>{children}</>

  if (status === 'checking') {
    return (
      <GateShell>
        <Loader2 size={22} className="mx-auto animate-spin text-[var(--muted)]" />
        <p className="text-xs text-[var(--muted)] mt-3">Checking vault…</p>
      </GateShell>
    )
  }

  if (status === 'error') {
    return (
      <GateShell>
        <AlertTriangle size={28} className="mx-auto mb-3 text-danger" />
        <h1 className="text-base font-semibold mb-1">Couldn&apos;t reach your vault</h1>
        <p className="text-xs text-[var(--muted)] mb-4">{error}</p>
        <button
          onClick={checkVault}
          className="px-4 py-2 text-sm rounded-lg border border-[var(--border)] hover:bg-[var(--tab-hover)]"
        >
          Retry
        </button>
      </GateShell>
    )
  }

  // Branches on `vault === null`, not `status === 'no-vault'`: createVault()
  // flips `status` to `'unlocking'` immediately on submit, before `vault` is
  // ever set (it's only set once `putVault` succeeds), so keying this on
  // `status` would swap CreateVaultForm out for UnlockForm the instant the
  // user submits — a real bug this fix closes, found while wiring
  // pendingNotice above. A normal unlock, by contrast, always has `vault`
  // already populated (from `checkVault()`) before its own 'unlocking' state
  // begins.
  return <GateShell>{!vault ? <CreateVaultForm /> : <UnlockForm unlocking={status === 'unlocking'} />}</GateShell>
}
