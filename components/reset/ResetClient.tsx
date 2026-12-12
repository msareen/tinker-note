'use client'

/**
 * `/reset#email=…&token=…` — finishes an admin password reset for a
 * server-managed account (`bun run reset-password <email>` issues the link).
 *
 * The token is read from the `#fragment`, which never reaches the server's
 * access logs. The server hands back the Vault Key (unlocked with its own
 * copy); this page wraps it under the new password and derives the new login
 * proof (`keyring.prepareAdminReset`), so the new password never leaves the
 * browser. Then it's an ordinary sign-in.
 */

import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { AlertTriangle, KeyRound, Loader2 } from 'lucide-react'
import * as keyring from '@/lib/crypto/keyring'
import { fromBase64Url } from '@/lib/crypto/primitives'
import { GateShell, PasswordField } from '@/components/vault/UnlockGate'

const MIN_PASSWORD_LENGTH = 12

export default function ResetClient({ appName }: { appName: string }) {
  const [email, setEmail] = useState('')
  const [token, setToken] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const [read, setRead] = useState(false)

  useEffect(() => {
    // Only ever *read* the fragment into state: the effect runs twice under
    // React Strict Mode, and the second run sees the fragment already cleared
    // below — it must not blank out what the first run found.
    const params = new URLSearchParams(window.location.hash.replace(/^#/, ''))
    const e = params.get('email')
    const t = params.get('token')
    if (e) setEmail(e)
    if (t) setToken(t)
    setRead(true)
    // Drop the token from the address bar and history.
    if (window.location.hash) history.replaceState(null, '', window.location.pathname)
  }, [])

  const canSubmit =
    !!email && !!token && password.length >= MIN_PASSWORD_LENGTH && password === confirm && !busy

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!canSubmit) return
    setBusy(true)
    setError(null)
    try {
      const beginRes = await fetch('/api/auth/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ step: 'begin', email, token }),
        cache: 'no-store',
      })
      const begin = (await beginRes.json().catch(() => ({}))) as { vk?: string; rev?: number; error?: string }
      if (!beginRes.ok || typeof begin.vk !== 'string' || typeof begin.rev !== 'number') {
        throw new Error(begin.error ?? 'Reset failed')
      }
      const payload = await keyring.prepareAdminReset(fromBase64Url(begin.vk), password)
      const finishRes = await fetch('/api/auth/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          step: 'finish',
          email,
          token,
          authProofNew: payload.authProofNew,
          kdf: payload.kdf,
          passwordWrap: payload.passwordWrap,
          expectedRev: begin.rev,
        }),
        cache: 'no-store',
      })
      const finish = (await finishRes.json().catch(() => ({}))) as { error?: string }
      if (!finishRes.ok) throw new Error(finish.error ?? 'Reset failed')
      setDone(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reset failed')
    } finally {
      setBusy(false)
    }
  }

  if (done) {
    return (
      <GateShell>
        <KeyRound size={28} className="mx-auto mb-3 text-[var(--accent)]" />
        <h1 className="text-lg font-semibold mb-1">Password changed</h1>
        <p className="text-xs text-[var(--muted)] mb-5">Sign in to {appName} with your new password.</p>
        <Link
          to="/login"
          className="block w-full py-2.5 rounded-lg bg-[var(--accent)] text-[var(--accent-fg)] font-medium text-sm hover:opacity-90"
        >
          Sign in
        </Link>
      </GateShell>
    )
  }

  return (
    <GateShell>
      <KeyRound size={28} className="mx-auto mb-3 text-[var(--accent)]" />
      <h1 className="text-lg font-semibold mb-1">Choose a new password</h1>
      <p className="text-xs text-[var(--muted)] mb-5">
        {email ? <>For {email}. </> : null}Your notes stay as they are; only the password changes.
      </p>
      {read && !token && (
        <div className="mb-3 p-2 rounded-sm bg-danger/10 border border-danger/30 text-danger text-xs flex items-start gap-2 text-left">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" />
          <span>This link is incomplete. Open the full link the server admin sent you.</span>
        </div>
      )}
      {error && (
        <div className="mb-3 p-2 rounded-sm bg-danger/10 border border-danger/30 text-danger text-xs flex items-start gap-2 text-left">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      <form onSubmit={handleSubmit} className="text-left flex flex-col gap-3">
        <div>
          <label className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-1">
            New password
          </label>
          <PasswordField value={password} onChange={setPassword} required autoComplete="new-password" name="new-password" />
          {password.length > 0 && password.length < MIN_PASSWORD_LENGTH && (
            <p className="text-[11px] text-warning mt-1">At least {MIN_PASSWORD_LENGTH} characters.</p>
          )}
        </div>
        <div>
          <label className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-1">
            Confirm password
          </label>
          <PasswordField value={confirm} onChange={setConfirm} required autoComplete="new-password" name="new-password-confirm" />
          {confirm.length > 0 && password !== confirm && (
            <p className="text-[11px] text-danger mt-1">Passwords don&apos;t match.</p>
          )}
        </div>
        <button
          type="submit"
          disabled={!canSubmit}
          className="mt-1 flex items-center justify-center gap-2 w-full py-2.5 rounded-lg bg-[var(--accent)] text-[var(--accent-fg)] font-medium text-sm hover:opacity-90 disabled:opacity-50"
        >
          {busy ? <Loader2 size={14} className="animate-spin" /> : null}
          {busy ? 'Changing password…' : 'Change password'}
        </button>
      </form>
    </GateShell>
  )
}
