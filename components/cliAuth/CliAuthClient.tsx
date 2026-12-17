'use client'

import { Suspense, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import { useSession } from '@/lib/authClient'
import { Terminal, ShieldCheck, Loader2, Copy, Check, AlertTriangle } from 'lucide-react'
import {
  parseCliAuthRequest,
  verificationInput,
  formatVerificationCode,
  callbackUrl,
  callbackDeniedUrl,
  encodeCompletionCode,
  type CliAuthRequest,
} from '@/connected-lib/src/cliAuth'
import { fromBase64Url, utf8ToBytes } from '@/lib/crypto/primitives'
import { WrongPasswordError } from '@/lib/crypto/keyring'
import { fetchVault } from '@/lib/crypto/vaultFile'
import { linkApiKeyToVault } from '@/lib/apiKeyVaultLink'
import { PasswordField } from '@/components/vault/UnlockGate'
import type { VaultFile } from '@/types/api'

const EXPIRY_OPTIONS: { label: string; days: number | null }[] = [
  { label: '30 days', days: 30 },
  { label: '90 days', days: 90 },
  { label: '1 year', days: 365 },
  { label: 'Never', days: null },
]

async function computeCode(req: CliAuthRequest): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', utf8ToBytes(verificationInput(req)))
  return formatVerificationCode(new Uint8Array(digest))
}

function Card({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] text-[var(--fg)] px-4 py-6">
      <div className="anim-pop w-full max-w-[440px] bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-2xl overflow-hidden shadow-[0_20px_50px_rgba(0,0,0,0.25)]">
        <div className="h-1 w-full bg-gradient-to-r from-[#7c5cf5] via-[#4f8bf9] to-[#f5a623]" />
        <div className="px-7 py-7 text-sm flex flex-col gap-4">{children}</div>
      </div>
    </div>
  )
}

type Phase =
  | { kind: 'loading' }
  | { kind: 'ready' }
  | { kind: 'working' }
  | { kind: 'manual'; code: string }
  | { kind: 'redirecting' }
  | { kind: 'cancelled' }

/**
 * `/cli-auth` — approves a `tinkernote auth` browser login. The CLI generated
 * both key pairs; this page sees only their public halves. It registers the
 * signing key, wraps the Vault Key to the CLI's X25519 key for an encrypted
 * vault, and hands back non-secret values. See `connected-lib/src/cliAuth.ts`.
 */
function CliAuthForm() {
  const [params] = useSearchParams()
  const { data: session } = useSession()
  const email = session?.user?.email ?? ''
  const req = useMemo(() => parseCliAuthRequest(params), [params])

  const [phase, setPhase] = useState<Phase>({ kind: 'loading' })
  const [code, setCode] = useState('')
  const [vault, setVault] = useState<VaultFile | null>(null)
  const [label, setLabel] = useState('')
  const [expiryIdx, setExpiryIdx] = useState(1)
  const [password, setPassword] = useState('')
  const [codeConfirmed, setCodeConfirmed] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (typeof req === 'string') return
    let cancelled = false
    setLabel(`CLI on ${req.host}`)
    Promise.all([computeCode(req), fetchVault()])
      .then(([c, v]) => {
        if (cancelled) return
        setCode(c)
        setVault(v)
        setPhase({ kind: 'ready' })
      })
      .catch((e) => {
        if (cancelled) return
        setError(e instanceof Error ? e.message : 'Could not load your vault')
        setPhase({ kind: 'ready' })
      })
    return () => {
      cancelled = true
    }
  }, [req])

  if (typeof req === 'string') {
    return (
      <Card>
        <h1 className="font-semibold text-base flex items-center gap-2">
          <AlertTriangle size={16} /> Invalid login link
        </h1>
        <p className="text-xs text-[var(--muted)]">
          {req} Start again from your terminal with <code>tinkernote auth</code>.
        </p>
      </Card>
    )
  }

  async function authorize() {
    if (typeof req === 'string') return
    if (!label.trim()) return setError('Label is required')
    if (vault && !password) return setError('Enter your Vault Password')
    setError('')
    setPhase({ kind: 'working' })
    let createdId: string | null = null
    try {
      const res = await fetch('/api/keys', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: label.trim(),
          expiresInDays: EXPIRY_OPTIONS[expiryIdx].days,
          publicKey: req.pub,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Failed to create the key')
      createdId = data.id

      if (vault) {
        await linkApiKeyToVault({
          password,
          vault,
          keyId: data.id,
          label: data.label,
          createdAt: data.createdAt,
          x25519PublicKey: fromBase64Url(req.xpub),
        })
      }
      setPassword('')

      const result = { state: req.state, keyId: data.id as string, email, vault: !!vault }
      if (req.port) {
        setPhase({ kind: 'redirecting' })
        window.location.href = callbackUrl(req.port, result)
      } else {
        setPhase({ kind: 'manual', code: encodeCompletionCode(result) })
      }
    } catch (e) {
      // Don't leave a key that can sign requests but has no vault access.
      if (createdId) {
        await fetch(`/api/keys?id=${encodeURIComponent(createdId)}`, { method: 'DELETE', cache: 'no-store' }).catch(
          () => {},
        )
      }
      setError(e instanceof WrongPasswordError ? 'Incorrect Vault Password' : e instanceof Error ? e.message : 'Failed')
      setPhase({ kind: 'ready' })
    }
  }

  function cancel() {
    if (typeof req === 'string') return
    setPhase({ kind: 'cancelled' })
    if (req.port) window.location.href = callbackDeniedUrl(req.port, req.state)
  }

  async function copyCode(value: string) {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      /* the code is selectable */
    }
  }

  if (phase.kind === 'loading') {
    return (
      <Card>
        <p className="flex items-center gap-2 text-[var(--muted)]">
          <Loader2 size={14} className="animate-spin" /> Loading…
        </p>
      </Card>
    )
  }

  if (phase.kind === 'redirecting') {
    return (
      <Card>
        <h1 className="font-semibold text-base flex items-center gap-2">
          <Check size={16} /> CLI authorized
        </h1>
        <p className="text-xs text-[var(--muted)]">Returning to your terminal. You can close this tab.</p>
      </Card>
    )
  }

  if (phase.kind === 'cancelled') {
    return (
      <Card>
        <h1 className="font-semibold text-base">Login cancelled</h1>
        <p className="text-xs text-[var(--muted)]">No key was created. You can close this tab.</p>
      </Card>
    )
  }

  if (phase.kind === 'manual') {
    return (
      <Card>
        <h1 className="font-semibold text-base flex items-center gap-2">
          <Check size={16} /> CLI authorized
        </h1>
        <p className="text-xs text-[var(--muted)]">
          Paste this completion code into your terminal. It contains no secret: the CLI already holds its keys.
        </p>
        <div className="flex items-start gap-2">
          <pre className="flex-1 bg-[var(--bg)] border border-[var(--border)] rounded-sm p-3 text-xs whitespace-pre-wrap break-all">
            {phase.code}
          </pre>
          <button
            onClick={() => copyCode(phase.code)}
            className="flex items-center gap-1 text-xs px-2 py-1 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)]"
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </Card>
    )
  }

  const working = phase.kind === 'working'
  return (
    <Card>
      <h1 className="font-semibold text-base flex items-center gap-2">
        <Terminal size={16} /> Authorize the tinkernote CLI
      </h1>
      <p className="text-xs text-[var(--muted)]">
        A terminal on <strong className="text-[var(--fg)]">{req.host}</strong> is asking to access{' '}
        <strong className="text-[var(--fg)]">{email || 'your account'}</strong>
        {vault ? ', including decrypting your notes' : ''}.
      </p>

      <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3 text-center">
        <div className="text-[10px] uppercase tracking-widest text-[var(--muted)] mb-1">Verification code</div>
        <div className="font-mono text-2xl font-semibold tracking-[0.2em]">{code}</div>
      </div>
      <label className="flex items-start gap-2 text-xs">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={codeConfirmed}
          onChange={(e) => setCodeConfirmed(e.target.checked)}
        />
        <span>
          I ran <code>tinkernote auth</code> myself, and my terminal shows this same code.
        </span>
      </label>

      <div className="flex gap-2">
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="Key label"
          className="flex-1 px-2.5 py-1.5 rounded-sm border border-[var(--border)] bg-[var(--bg)] text-xs"
        />
        <select
          value={expiryIdx}
          onChange={(e) => setExpiryIdx(Number(e.target.value))}
          className="px-2 py-1.5 rounded-sm border border-[var(--border)] bg-[var(--bg)] text-xs"
        >
          {EXPIRY_OPTIONS.map((o, i) => (
            <option key={o.label} value={i}>
              Expires: {o.label}
            </option>
          ))}
        </select>
      </div>

      {vault && (
        <PasswordField
          value={password}
          onChange={setPassword}
          placeholder="Vault Password"
          autoComplete="current-password"
          name="current-password"
        />
      )}

      <div className="flex items-start gap-2 rounded-lg border border-[var(--border)] bg-[var(--tab-hover)] p-2.5 text-[11px] text-[var(--muted)]">
        <ShieldCheck size={13} className="mt-0.5 shrink-0" />
        <p>
          The CLI created its keys on {req.host}; this page only sees their public halves, and no secret is sent back.
          {vault ? ' Your Vault Password stays in this browser.' : ''} You can revoke the key any time in Settings →
          Manage API Keys.
        </p>
      </div>

      {error && <p className="text-xs text-danger">{error}</p>}

      <div className="flex gap-2 justify-end">
        <button
          onClick={cancel}
          disabled={working}
          className="text-xs py-1.5 px-3 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)]"
        >
          Cancel
        </button>
        <button
          onClick={authorize}
          disabled={working || !codeConfirmed || !email}
          className="text-xs py-1.5 px-3 rounded-sm bg-[var(--accent)] text-white disabled:opacity-50 flex items-center gap-1.5"
        >
          {working && <Loader2 size={12} className="animate-spin" />}
          Authorize
        </button>
      </div>
    </Card>
  )
}

export default function CliAuthClient() {
  return (
    <Suspense>
      <CliAuthForm />
    </Suspense>
  )
}
