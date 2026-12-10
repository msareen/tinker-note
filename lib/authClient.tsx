import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { Session } from '@/types/session'

/**
 * Browser side of the session layer: `useSession`, `signIn`, `signOut` and
 * `getSession`, with the same call shapes and return values as the next-auth
 * client the app used, speaking the same `/api/auth/*` wire protocol (see
 * `server/auth.ts`). Components therefore changed by import path only.
 */

type SessionStatus = 'loading' | 'authenticated' | 'unauthenticated'

interface SessionContextValue {
  /** `null` while the first fetch is in flight (see `status`) and when signed out. */
  data: Session | null
  status: SessionStatus
  update: () => Promise<Session | null>
}

const SessionContext = createContext<SessionContextValue | undefined>(undefined)

const CHANNEL = 'tinker-auth'

function broadcastChange() {
  try {
    const ch = new BroadcastChannel(CHANNEL)
    ch.postMessage({ event: 'session', ts: Date.now() })
    ch.close()
  } catch {
    /* BroadcastChannel unavailable */
  }
}

/** The current session, or `null` when signed out. Never throws. */
export async function getSession(): Promise<Session | null> {
  try {
    const res = await fetch('/api/auth/session', { cache: 'no-store', credentials: 'same-origin' })
    if (!res.ok) return null
    const body = (await res.json()) as Session | Record<string, never>
    return body && 'user' in body && body.user ? (body as Session) : null
  } catch {
    return null
  }
}

export async function getCsrfToken(): Promise<string> {
  const res = await fetch('/api/auth/csrf', { cache: 'no-store', credentials: 'same-origin' })
  const { csrfToken } = (await res.json()) as { csrfToken: string }
  return csrfToken
}

export interface SignInResult {
  error: string | null
  status: number
  ok: boolean
  url: string | null
}

/**
 * `signIn('credentials', { ..., redirect: false })` resolves with the outcome;
 * anything else (`signIn('google', { callbackUrl })`) navigates away.
 */
export async function signIn(
  provider: 'credentials' | 'google',
  options: { callbackUrl?: string; redirect?: boolean; [field: string]: unknown } = {},
): Promise<SignInResult | undefined> {
  const { callbackUrl = window.location.href, redirect = true, ...fields } = options
  const isCredentials = provider === 'credentials'
  const body = new URLSearchParams()
  for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== null) body.set(k, String(v))
  body.set('csrfToken', await getCsrfToken())
  body.set('callbackUrl', callbackUrl)
  body.set('json', 'true')

  const res = await fetch(`/api/auth/${isCredentials ? 'callback' : 'signin'}/${provider}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    credentials: 'same-origin',
  })
  const data = (await res.json()) as { url?: string }

  if (redirect || !isCredentials) {
    const url = data.url ?? callbackUrl
    window.location.href = url
    if (url.includes('#')) window.location.reload()
    return undefined
  }

  const error = data.url ? new URL(data.url, window.location.href).searchParams.get('error') : null
  if (res.ok) broadcastChange()
  return { error, status: res.status, ok: res.ok, url: error ? null : (data.url ?? null) }
}

export async function signOut(options: { callbackUrl?: string; redirect?: boolean } = {}): Promise<void> {
  const { callbackUrl = window.location.href, redirect = true } = options
  const body = new URLSearchParams({ csrfToken: await getCsrfToken(), callbackUrl, json: 'true' })
  const res = await fetch('/api/auth/signout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    credentials: 'same-origin',
  })
  const data = (await res.json()) as { url?: string }
  broadcastChange()
  if (redirect) {
    const url = data.url ?? callbackUrl
    window.location.href = url
    if (url.includes('#')) window.location.reload()
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<Session | null>(null)
  const [loaded, setLoaded] = useState(false)

  const refresh = useCallback(async () => {
    const next = await getSession()
    setData(next)
    setLoaded(true)
    return next
  }, [])

  useEffect(() => {
    void refresh()
    // Another tab signed in/out.
    let channel: BroadcastChannel | null = null
    try {
      channel = new BroadcastChannel(CHANNEL)
      channel.onmessage = () => void refresh()
    } catch {
      /* no BroadcastChannel */
    }
    // Same refetch the app relied on for approval changes: when the tab comes back.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      channel?.close()
    }
  }, [refresh])

  const value = useMemo<SessionContextValue>(
    () => ({
      data,
      status: !loaded ? 'loading' : data ? 'authenticated' : 'unauthenticated',
      update: refresh,
    }),
    [data, loaded, refresh],
  )
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

/**
 * A session that never changes and never touches the network, for a shell with
 * no account (the desktop app's Local mode): components that read the session
 * get `null`, and nothing calls `/api/auth/*`.
 */
export function StaticSessionProvider({ children }: { children: ReactNode }) {
  const value = useMemo<SessionContextValue>(() => ({ data: null, status: 'unauthenticated', update: async () => null }), [])
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext)
  if (!ctx) throw new Error('useSession must be used inside <SessionProvider>')
  return ctx
}
