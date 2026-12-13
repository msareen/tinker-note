'use client'

import { useEffect, useState } from 'react'
import { useNavigate, Link } from 'react-router'
import { signIn } from '@/lib/authClient'
import { AlertTriangle, Loader2, ShieldCheck } from 'lucide-react'
import * as keyring from '@/lib/crypto/keyring'
import { GateShell, NoRecoveryWarning, PasswordField, RecoveryReveal } from '@/components/vault/UnlockGate'
import type { AuthRegisterRequest } from '@/types/api'

const FOLDER_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/
export const MIN_PASSWORD_LENGTH = 12

function suggestFolderName(email: string): string {
  const local = email.split('@')[0] ?? ''
  return (
    local
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'user'
  )
}

/**
 * Registers a new email/password account.
 *
 * Unlike the Google signup path, a password account is encrypted from the
 * first request: `keyring.createVault(password, 'login-password')` runs
 * entirely client-side before anything reaches the server (see
 * `lib/crypto/keyring.ts` and AGENTS.md's zero-knowledge design notes, §8),
 * and the *same* `authProof` it derives is reused to sign in immediately
 * after registering — one password, one prompt, no separate unlock step.
 */
export default function RegisterClient({ appName }: { appName: string }) {
  const navigate = useNavigate()
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [folderName, setFolderName] = useState('')
  const [folderTouched, setFolderTouched] = useState(false)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [revealedKey, setRevealedKey] = useState<string | null>(null)
  const [pendingAuthProof, setPendingAuthProof] = useState<{ email: string; authProof: string } | null>(null)
  const [protection, setProtection] = useState<'end-to-end' | 'server-managed'>('end-to-end')
  const [serverManagedAvailable, setServerManagedAvailable] = useState(false)

  // Server-managed is only offered when this server has a server key.
  useEffect(() => {
    fetch('/api/auth/server-key', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'probe@example.invalid' }),
    })
      .then((res) => setServerManagedAvailable(res.ok))
      .catch(() => setServerManagedAvailable(false))
  }, [])

  const effectiveFolderName = folderTouched ? folderName : suggestFolderName(email)
  const tooShort = password.length > 0 && password.length < MIN_PASSWORD_LENGTH
  const mismatch = confirm.length > 0 && password !== confirm
  const canSubmit =
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) &&
    FOLDER_NAME_PATTERN.test(effectiveFolderName) &&
    password.length >= MIN_PASSWORD_LENGTH &&
    password === confirm &&
    !submitting

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!canSubmit) return
    setSubmitting(true)
    setError(null)
    try {
      let serverKey: { kid: string; pub: string } | undefined
      if (protection === 'server-managed') {
        const keyRes = await fetch('/api/auth/server-key', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email }),
        })
        if (!keyRes.ok) throw new Error('This server can’t manage vaults right now — choose end-to-end, or try again.')
        serverKey = (await keyRes.json()) as { kid: string; pub: string }
      }
      const { vault, recoveryKey, authProof } = await keyring.createVault(password, 'login-password', { serverKey })
      if (!authProof) throw new Error('Failed to derive login credential') // cannot happen for kekSource 'login-password'

      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          name: name.trim() || undefined,
          folderName: effectiveFolderName,
          authProof,
          vault,
        } satisfies AuthRegisterRequest),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        keyring.lock()
        setError(data.error ?? 'Registration failed')
        return
      }

      setPendingAuthProof({ email, authProof })
      setRevealedKey(recoveryKey)
    } catch (err) {
      keyring.lock()
      setError(err instanceof Error ? err.message : 'Registration failed')
    } finally {
      setSubmitting(false)
    }
  }

  async function handleContinue() {
    if (!pendingAuthProof) return
    // Reuses the authProof already derived at registration — no second
    // password prompt. See the module doc above.
    //
    // This normally does *not* yield a session: `POST /api/auth/register`
    // creates the account as `approval: 'pending'`, and `authOptions`' signIn
    // callback denies a pending account with a `PendingApproval` redirect. So
    // the success branch only fires if approval policy ever lets a fresh
    // account straight through — otherwise we send them to the login page,
    // which already renders the "awaiting approval" notice. `/pending` is not
    // an option here: it requires a session that a denied sign-in never issues.
    //
    // Wrapped because a throw here would strand the user on the recovery-key
    // screen with no way forward, having just been shown a key they can never
    // see again.
    try {
      const result = await signIn('credentials', {
        email: pendingAuthProof.email,
        authProof: pendingAuthProof.authProof,
        redirect: false,
      })
      if (result && !result.error) {
        navigate('/pending')
        return
      }
      // A rejected proof here means the email already had an account (the server
      // answers a duplicate registration exactly like a new one). Say "pending"
      // either way, so this screen can't be used to learn who has an account.
      const error = !result?.error || result.error === 'CredentialsSignin' ? 'PendingApproval' : result.error
      navigate(`/login?error=${encodeURIComponent(error)}`)
    } catch {
      navigate('/login?error=PendingApproval')
    }
  }

  if (revealedKey) {
    return (
      <GateShell>
        <RecoveryReveal recoveryKey={revealedKey} onContinue={handleContinue} serverManaged={protection === 'server-managed'} />
      </GateShell>
    )
  }

  return (
    <GateShell>
      <ShieldCheck size={28} className="mx-auto mb-3 text-[var(--accent)]" />
      <h1 className="text-lg font-semibold mb-1">Create your {appName} account</h1>
      <p className="text-xs text-[var(--muted)] mb-5">
        Your notes are always encrypted. Your password is also your Vault Password: it encrypts
        your notes on this device before they reach the server, which never sees it. Because it
        protects the notes themselves, don&apos;t reuse a password from anywhere else.
      </p>

      {error && (
        <div className="mb-4 p-2.5 rounded-lg bg-danger/10 border border-danger/30 text-danger text-xs text-left flex items-start gap-2">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="text-left flex flex-col gap-3">
        <div>
          <label className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-1">
            Email
          </label>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoFocus
            required
            autoComplete="username"
            name="username"
            className="w-full bg-[var(--bg)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm focus:outline-hidden focus:border-[var(--accent)]"
          />
        </div>
        <div>
          <label className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-1">
            Name (optional)
          </label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full bg-[var(--bg)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm focus:outline-hidden focus:border-[var(--accent)]"
          />
        </div>
        <div>
          <label className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-1">
            Folder name
          </label>
          <input
            type="text"
            value={effectiveFolderName}
            onChange={(e) => {
              setFolderTouched(true)
              setFolderName(e.target.value.toLowerCase())
            }}
            required
            className="w-full bg-[var(--bg)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm font-mono focus:outline-hidden focus:border-[var(--accent)]"
          />
          <p className="text-[11px] text-[var(--muted)] mt-1">
            Lowercase letters, digits, and dashes. Used as your vault directory name.
          </p>
        </div>
        {serverManagedAvailable ? (
          <fieldset className="flex flex-col gap-1.5">
            <legend className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-1">
              How your notes are protected
            </legend>
            <label className="flex items-start gap-2 text-xs">
              <input
                type="radio"
                name="protection"
                checked={protection === 'end-to-end'}
                onChange={() => setProtection('end-to-end')}
                className="mt-0.5"
              />
              <span>
                <span className="font-medium">End-to-end encrypted (recommended)</span>
                <span className="block text-[11px] text-[var(--muted)]">
                  Only your devices can read your notes. If you forget your password, only your recovery key gets you back in.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-xs">
              <input
                type="radio"
                name="protection"
                checked={protection === 'server-managed'}
                onChange={() => setProtection('server-managed')}
                className="mt-0.5"
              />
              <span>
                <span className="font-medium">Server-managed</span>
                <span className="block text-[11px] text-[var(--muted)]">
                  Encrypted on disk, but the server can unlock it: no password prompt on new devices, server search, an
                  admin password reset, and remote MCP. Whoever runs the server can read your notes.
                </span>
              </span>
            </label>
          </fieldset>
        ) : null}
        {protection === 'end-to-end' && (
          <NoRecoveryWarning lead="End-to-end encrypted: only your devices can read your notes." />
        )}
        <div>
          <label className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-1">
            Password (Vault Password)
          </label>
          <PasswordField
            value={password}
            onChange={setPassword}
            required
            autoComplete="new-password"
            name="new-password"
          />
          {tooShort && (
            <p className="text-[11px] text-warning mt-1">At least {MIN_PASSWORD_LENGTH} characters.</p>
          )}
        </div>
        <div>
          <label className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-1">
            Confirm password
          </label>
          <PasswordField
            value={confirm}
            onChange={setConfirm}
            required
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
          {submitting ? <Loader2 size={14} className="animate-spin" /> : null}
          {submitting ? 'Creating account…' : 'Create account'}
        </button>
      </form>

      <p className="mt-4 text-[11px] text-[var(--muted)]">
        Don&apos;t want encryption? Sign up with Google instead — there, encryption is optional and
        you can turn it on later.{' '}
        <Link to="/signup" className="text-[var(--accent)] hover:underline font-medium">
          Sign up with Google
        </Link>
      </p>

      <div className="mt-3 text-xs text-[var(--muted)]">
        Already have an account?{' '}
        <Link to="/login" className="text-[var(--accent)] hover:underline font-medium">
          Sign in
        </Link>
      </div>
    </GateShell>
  )
}
