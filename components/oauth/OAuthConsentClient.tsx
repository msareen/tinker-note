'use client'

import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { useSession } from '@/lib/authClient'
import { AlertTriangle, Globe, Loader2, ShieldCheck } from 'lucide-react'

interface Described {
  clientName: string
  redirectHost: string
  blocked: string | null
  remoteMcpOn: boolean
}

type Phase =
  | { kind: 'loading' }
  | { kind: 'ready'; info: Described }
  | { kind: 'working' }
  | { kind: 'redirecting' }
  | { kind: 'error'; message: string; returnTo?: string }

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

/**
 * `/oauth/authorize` — the consent page of the OAuth flow for web connectors
 * (claude.ai, ChatGPT, …; server side in `server/oauth.ts`). The visitor is
 * signed in already (the server gate sends anyone else to /login and back with
 * this query string intact). The app's name is whatever the app called itself
 * when it registered, so the page leads with *where it will send the user next*
 * and says plainly that the name is the app's own claim.
 */
export default function OAuthConsentClient() {
  const [params] = useSearchParams()
  const { data: session } = useSession()
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' })

  useEffect(() => {
    let cancelled = false
    fetch(`/api/oauth/authorize?${params.toString()}`, { cache: 'no-store' })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}))
        if (cancelled) return
        if (res.ok) setPhase({ kind: 'ready', info: body as Described })
        else setPhase({ kind: 'error', message: body.message ?? body.error ?? 'Could not read the request.', returnTo: body.redirectTo })
      })
      .catch(() => !cancelled && setPhase({ kind: 'error', message: 'Could not reach the server.' }))
    return () => {
      cancelled = true
    }
  }, [params])

  async function decide(decision: 'approve' | 'deny') {
    setPhase({ kind: 'working' })
    try {
      const res = await fetch('/api/oauth/authorize', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, params: Object.fromEntries(params) }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok || typeof body.redirectTo !== 'string') {
        setPhase({ kind: 'error', message: body.message ?? body.error ?? 'Something went wrong.', returnTo: body.redirectTo })
        return
      }
      setPhase({ kind: 'redirecting' })
      window.location.assign(body.redirectTo)
    } catch {
      setPhase({ kind: 'error', message: 'Could not reach the server.' })
    }
  }

  if (phase.kind === 'loading' || phase.kind === 'working' || phase.kind === 'redirecting') {
    return (
      <Card>
        <p className="flex items-center gap-2 text-[var(--muted)]">
          <Loader2 size={14} className="animate-spin" />
          {phase.kind === 'redirecting' ? 'Returning to the app…' : 'Please wait…'}
        </p>
      </Card>
    )
  }

  if (phase.kind === 'error') {
    return (
      <Card>
        <h1 className="font-semibold text-base flex items-center gap-2">
          <AlertTriangle size={16} /> Can&apos;t connect this app
        </h1>
        <p className="text-xs text-[var(--muted)]">{phase.message}</p>
        {phase.returnTo && (
          <a href={phase.returnTo} className="self-start text-xs underline">
            Return to the app
          </a>
        )}
      </Card>
    )
  }

  const { info } = phase
  return (
    <Card>
      <h1 className="font-semibold text-base flex items-center gap-2">
        <Globe size={16} /> Connect {info.clientName}?
      </h1>
      {session?.user?.email && <p className="text-xs text-[var(--muted)]">Signed in as {session.user.email}</p>}

      <div className="rounded-lg border border-[var(--border)] p-3 text-xs flex flex-col gap-1.5">
        <p>
          If you allow this, it will send you back to <strong className="break-all">{info.redirectHost}</strong> and that app
          will be able to <strong>read, search, create, edit, move and delete notes</strong> in your vault, until you
          disconnect it.
        </p>
        <p className="text-[var(--muted)]">
          The name &ldquo;{info.clientName}&rdquo; is what the app called itself. Only continue if you just started this
          from that app, and the address above looks right.
        </p>
      </div>

      {info.blocked ? (
        <p className="text-xs text-warning">{info.blocked}</p>
      ) : (
        <div className="flex items-start gap-2 rounded-lg border border-[var(--border)] bg-[var(--tab-hover)] p-2.5 text-[11px] text-[var(--muted)]">
          <ShieldCheck size={13} className="mt-0.5 shrink-0" />
          <p>
            The server reads your notes on the app&apos;s behalf, which is why this needs a server-managed (or unencrypted)
            vault.
            {!info.remoteMcpOn && ' Allowing this also switches on Remote MCP for your account.'} You can disconnect the
            app any time in Settings → Connect coding agents.
          </p>
        </div>
      )}

      <div className="flex gap-2">
        <button
          onClick={() => decide('approve')}
          disabled={!!info.blocked}
          className="flex-1 py-2 rounded-md bg-[var(--accent)] text-white text-sm font-medium disabled:opacity-50"
        >
          Allow
        </button>
        <button
          onClick={() => decide('deny')}
          className="flex-1 py-2 rounded-md border border-[var(--border)] text-sm hover:bg-[var(--tab-hover)]"
        >
          Cancel
        </button>
      </div>
    </Card>
  )
}
