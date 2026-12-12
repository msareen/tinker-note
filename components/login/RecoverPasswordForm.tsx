'use client'

import { signIn } from '@/lib/authClient'
import { useNavigate } from 'react-router'
import { useState } from 'react'
import { AlertTriangle, KeyRound, Loader2 } from 'lucide-react'
import * as keyring from '@/lib/crypto/keyring'
import { LoginRecoveryError, loginRecoveryMessage, runLoginRecovery } from '@/lib/crypto/loginRecovery'
import { PasswordField } from '@/components/vault/UnlockGate'
import { MIN_PASSWORD_LENGTH } from '@/components/register/RegisterClient'

/**
 * "Forgot password?" for an email/password account: reset the password with
 * the recovery key, without needing the old one or an existing session. See
 * `lib/crypto/loginRecovery.ts` for the request sequence and
 * `feature/e2ee-vault/phase-3.5-login-password-recovery.md` for the design.
 *
 * On success the keyring is already unlocked, so after signing in with the new
 * credential the user goes straight to the app — same as a normal login.
 */
export function RecoverPasswordForm({ callbackUrl, onBack }: { callbackUrl: string; onBack: () => void }) {
  const navigate = useNavigate()
  const [email, setEmail] = useState('')
  const [recoveryKey, setRecoveryKey] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const tooShort = newPassword.length > 0 && newPassword.length < MIN_PASSWORD_LENGTH
  const mismatch = confirm.length > 0 && confirm !== newPassword
  const canSubmit =
    !submitting && !!email && !!recoveryKey.trim() && newPassword.length >= MIN_PASSWORD_LENGTH && newPassword === confirm

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!canSubmit) return
    setSubmitting(true)
    setError(null)
    try {
      const { authProofNew } = await runLoginRecovery(email, recoveryKey, newPassword)

      const signInResult = await signIn('credentials', {
        email: email.trim().toLowerCase(),
        authProof: authProofNew,
        redirect: false,
      })
      if (!signInResult || signInResult.error) {
        keyring.lock()
        setError('Your password was reset, but sign-in failed. Go back and sign in with your new password.')
        return
      }

      // Don't leave the secrets in component state past the point of use.
      setRecoveryKey('')
      setNewPassword('')
      setConfirm('')
      navigate(callbackUrl)
    } catch (err) {
      setError(loginRecoveryMessage(err instanceof LoginRecoveryError ? err.kind : 'unknown'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <form onSubmit={handleSubmit} className="text-left flex flex-col gap-2.5">
      <p className="text-xs text-[var(--muted)]">
        Enter your email, the recovery key you saved when you created your account, and a new password.
        Your notes are not affected.
      </p>
      {error && (
        <div className="p-2.5 rounded-lg bg-danger/10 border border-danger/30 text-danger text-xs flex items-start gap-2">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      <input
        type="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        placeholder="Email"
        required
        autoComplete="username"
        name="username"
        className="w-full bg-[var(--bg)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm focus:outline-hidden focus:border-[var(--accent)]"
      />
      <input
        type="text"
        value={recoveryKey}
        onChange={(e) => setRecoveryKey(e.target.value)}
        placeholder="Recovery key"
        required
        autoComplete="off"
        spellCheck={false}
        name="recovery-key"
        className="w-full bg-[var(--bg)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm font-mono focus:outline-hidden focus:border-[var(--accent)]"
      />
      <PasswordField
        value={newPassword}
        onChange={setNewPassword}
        placeholder="New password"
        required
        autoComplete="new-password"
        name="new-password"
      />
      {tooShort && <p className="text-[11px] text-warning -mt-1">At least {MIN_PASSWORD_LENGTH} characters.</p>}
      <PasswordField
        value={confirm}
        onChange={setConfirm}
        placeholder="Confirm new password"
        required
        autoComplete="new-password"
        name="confirm-new-password"
      />
      {mismatch && <p className="text-[11px] text-warning -mt-1">Passwords don&apos;t match.</p>}
      <button
        type="submit"
        disabled={!canSubmit}
        className="flex items-center justify-center gap-2 w-full py-2.5 rounded-[10px] bg-[var(--accent)] text-[var(--accent-fg)] font-medium text-sm hover:opacity-90 disabled:opacity-50 transition-opacity"
      >
        {submitting ? <Loader2 size={14} className="animate-spin" /> : <KeyRound size={14} />}
        {submitting ? 'Resetting…' : 'Reset password and sign in'}
      </button>
      <button
        type="button"
        onClick={onBack}
        className="text-xs text-[var(--muted)] hover:text-[var(--fg)] transition-colors"
      >
        Back to sign in
      </button>
    </form>
  )
}
