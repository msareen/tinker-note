'use client'

import { signIn } from 'next-auth/react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { Suspense, useState } from 'react'
import { AlertTriangle, Loader2, Lock } from 'lucide-react'
import * as keyring from '@/lib/crypto/keyring'
import { zeroize } from '@/lib/crypto/primitives'
import { fetchVault } from '@/lib/crypto/vaultFile'
import { PasswordField } from '@/components/vault/UnlockGate'
import { RecoverPasswordForm } from '@/components/login/RecoverPasswordForm'
import type { CustomizationConfig } from '@/lib/customization'
import type { AuthSaltResponse } from '@/types/api'

type Props = Pick<CustomizationConfig, 'appName' | 'loginTagline'>

/**
 * The password proved out but the account isn't usable yet — `authOptions`'
 * `signIn` callback denied it with a reason, which next-auth surfaces as the
 * `error` query param of the URL it returned. Mapping it here keeps a pending
 * or rejected account from being told its password is wrong.
 */
function signInMessage(error: string | null | undefined): string {
  if (error === 'PendingApproval') {
    return 'Your account is pending admin approval. You’ll be able to sign in once approved.'
  }
  if (error === 'Rejected') return 'Access denied. Contact the admin if you think this is a mistake.'
  if (error === 'AccessDenied') return 'This account is not permitted to sign in.'
  return 'Incorrect email or password.'
}

/**
 * Email/password login — the one-step version described in AGENTS.md's
 * zero-knowledge design notes, §8 "Login, and why it unlocks in one step":
 * fetch the salt, derive `authProof` + `KEK` from the password once,
 * sign in with `authProof`, then unwrap the Vault Key with the
 * already-derived `KEK` — no second prompt. `kek` (raw bytes) lives only in
 * this component's state for the few moments this takes, and is zeroized
 * right after use regardless of outcome.
 */
function PasswordLoginForm({ callbackUrl }: { callbackUrl: string }) {
  const router = useRouter()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [recovering, setRecovering] = useState(false)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!email || !password || submitting) return
    setSubmitting(true)
    setError(null)
    try {
      const saltRes = await fetch('/api/auth/salt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      })
      if (!saltRes.ok) throw new Error('Failed to reach the server')
      const { salt, m, t, p }: AuthSaltResponse = await saltRes.json()

      const { authProof, kek } = await keyring.deriveLoginCredential(password, salt, { m, t, p })

      const signInResult = await signIn('credentials', { email, authProof, redirect: false })
      if (!signInResult || signInResult.error) {
        zeroize(kek)
        setError(signInMessage(signInResult?.error))
        return
      }

      try {
        const vault = await fetchVault()
        if (vault) {
          await keyring.unlockWithDerivedKek(kek, vault)
        }
        // No vault yet is unexpected for a login-password account (registration
        // always creates one atomically) — sign-in still succeeded, so let the
        // app's own vault check surface it rather than blocking navigation here.
      } finally {
        zeroize(kek)
      }

      router.push(callbackUrl)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed')
    } finally {
      setSubmitting(false)
    }
  }

  if (recovering) {
    return <RecoverPasswordForm callbackUrl={callbackUrl} onBack={() => setRecovering(false)} />
  }

  return (
    <form onSubmit={handleSubmit} className="text-left flex flex-col gap-2.5">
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
        className="w-full bg-[var(--bg)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-[var(--accent)]"
      />
      <PasswordField
        value={password}
        onChange={setPassword}
        placeholder="Password"
        required
        autoComplete="current-password"
        name="current-password"
      />
      <button
        type="submit"
        disabled={submitting}
        className="flex items-center justify-center gap-2 w-full py-2.5 rounded-[10px] bg-[var(--accent)] text-[var(--accent-fg)] font-medium text-sm hover:opacity-90 disabled:opacity-50 transition-opacity"
      >
        {submitting ? <Loader2 size={14} className="animate-spin" /> : <Lock size={14} />}
        {submitting ? 'Signing in…' : 'Sign in'}
      </button>
      <button
        type="button"
        onClick={() => setRecovering(true)}
        className="text-xs text-[var(--muted)] hover:text-[var(--fg)] transition-colors"
      >
        Forgot password?
      </button>
    </form>
  )
}

function LoginForm({ appName, loginTagline }: Props) {
  const params = useSearchParams()
  const error = params.get('error')
  const callbackUrl = params.get('callbackUrl') ?? '/editor'

  let errorBlock: React.ReactNode = null
  if (error === 'AccessDenied') {
    errorBlock = (
      <div className="mb-4 p-2.5 rounded-lg bg-danger/10 border border-danger/30 text-danger text-xs text-left">
        403 Error: User entry not found. Please sign up to request access.
      </div>
    )
  } else if (error === 'PendingApproval') {
    errorBlock = (
      <div className="mb-4 p-2.5 rounded-lg bg-warning/10 border border-warning/30 text-warning text-xs text-left">
        Your account is pending admin approval. You&apos;ll be able to sign in once approved.
      </div>
    )
  } else if (error === 'Rejected') {
    errorBlock = (
      <div className="mb-4 p-2.5 rounded-lg bg-danger/10 border border-danger/30 text-danger text-xs text-left">
        Access denied. Contact the admin if you think this is a mistake.
      </div>
    )
  } else if (error) {
    errorBlock = (
      <div className="mb-4 p-2.5 rounded-lg bg-warning/10 border border-warning/30 text-warning text-xs text-left">
        Authentication error. Please try again.
      </div>
    )
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] text-[var(--fg)] px-4 py-6">
      <div className="w-full max-w-[400px] bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-2xl overflow-hidden text-center shadow-[0_20px_50px_rgba(0,0,0,0.25)]">
        <div className="h-1 w-full bg-gradient-to-r from-[#7c5cf5] via-[#4f8bf9] to-[#f5a623]" />
        <div className="px-7 py-7">

        <div className="text-[24px] font-bold tracking-tight mb-1 bg-gradient-to-r from-[#7c5cf5] to-[#4f8bf9] bg-clip-text text-transparent">
          {appName}
        </div>
        <p className="text-xs text-[var(--muted)] mb-5">{loginTagline}</p>

        {errorBlock}

        <p className="text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-3">Sign in</p>

        <button
          onClick={() => signIn('google', { callbackUrl })}
          className="flex items-center justify-center gap-2 w-full py-2.5 px-4 rounded-[10px] bg-white hover:bg-gray-100 text-[#111] font-medium text-sm transition-all hover:-translate-y-px"
        >
          <svg width="18" height="18" viewBox="0 0 24 24">
            <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4"/>
            <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
            <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/>
            <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
          </svg>
          Sign in with Google
        </button>

        <div className="flex items-center gap-3 my-4">
          <div className="flex-1 h-px bg-[var(--border)]" />
          <span className="text-[10px] uppercase tracking-widest text-[var(--muted)]">or</span>
          <div className="flex-1 h-px bg-[var(--border)]" />
        </div>

        <PasswordLoginForm callbackUrl={callbackUrl} />

        <div className="mt-4 text-xs text-[var(--muted)]">
          Don&apos;t have an account?{' '}
          <Link href="/signup" className="text-[var(--accent)] hover:underline font-medium">
            Sign up with Google
          </Link>
          {' · '}
          <Link href="/register" className="text-[var(--accent)] hover:underline font-medium">
            Register with a password
          </Link>
        </div>

        <p className="mt-6 text-[11px] text-[var(--muted)]">{appName} &mdash; private notes reader</p>
        <a href="/blog" className="mt-1 block text-[11px] text-[var(--accent)] hover:underline">
          ← Blog
        </a>
        </div>
      </div>
    </div>
  )
}

export default function LoginClient(props: Props) {
  return (
    <Suspense>
      <LoginForm {...props} />
    </Suspense>
  )
}
