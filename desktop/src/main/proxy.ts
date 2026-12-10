import { APP_ORIGIN } from '../shared/ipc'
import { CookieJar } from './cookieJar'

/** Headers the proxy never forwards upstream (the renderer must not choose them). */
const DROP_REQUEST = new Set(['host', 'origin', 'referer', 'cookie', 'connection', 'content-length', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest', 'sec-fetch-user'])
/** …and never returns to the renderer (`set-cookie` is consumed by the jar). */
const DROP_RESPONSE = new Set(['set-cookie', 'content-encoding', 'content-length', 'transfer-encoding', 'connection', 'strict-transport-security', 'content-security-policy'])

export function isProxiedPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/')
}

/** Swaps the real server origin for the app origin in text the renderer will act on. */
export function rewriteOrigin(text: string, serverOrigin: string): string {
  return text.split(serverOrigin).join(APP_ORIGIN)
}

import type { Credential } from './bearer'

export interface ProxyDeps {
  fetch: typeof fetch
  jar: CookieJar
  serverOrigin: () => string
  /** The API credential, when signed in with the browser flow. Requests are then signed here, not by cookie. */
  credential?: () => Credential | null
  /** Sign out of a credential session: revoke the key and forget it. Resolves false when the server could not be reached. */
  signOut?: () => Promise<boolean>
  /** Called after a response changed the cookie jar, so it can be persisted. */
  onCookies?: () => void
}

export function createProxy({ fetch: doFetch, jar, serverOrigin, credential, signOut, onCookies }: ProxyDeps) {
  return async function proxy(req: Request): Promise<Response> {
    const origin = serverOrigin()
    if (!origin) return Response.json({ error: 'no-server' }, { status: 503 })
    const incoming = new URL(req.url)
    const target = origin + incoming.pathname + incoming.search
    const cred = credential?.() ?? null

    // With a credential there is no cookie session; the few session endpoints the SPA asks are answered here.
    if (cred) {
      if (incoming.pathname === '/api/auth/session') return Response.json({ user: { email: cred.email, name: cred.email, isAdmin: false }, expires: new Date(Date.now() + 86_400_000).toISOString() })
      if (incoming.pathname === '/api/auth/guard') return Response.json({ redirect: null })
      if (incoming.pathname === '/api/auth/csrf') return Response.json({ csrfToken: 'credential-session' })
      if (incoming.pathname === '/api/auth/signout' && req.method === 'POST') {
        const done = (await signOut?.()) ?? true
        return done ? Response.json({ url: `${APP_ORIGIN}/editor` }) : Response.json({ error: 'server-unreachable' }, { status: 502 })
      }
    }

    const headers = new Headers()
    req.headers.forEach((v, k) => {
      if (!DROP_REQUEST.has(k.toLowerCase())) headers.set(k, v)
    })
    if (cred) headers.set('authorization', `Bearer ${cred.assertion()}`)
    else {
      const cookie = jar.header()
      if (cookie) headers.set('cookie', cookie)
    }
    // Auth routes check the origin for CSRF; the server sees its own.
    headers.set('origin', origin)

    const hasBody = req.method !== 'GET' && req.method !== 'HEAD'
    let upstream: Response
    try {
      upstream = await doFetch(target, { method: req.method, headers, body: hasBody ? await req.arrayBuffer() : undefined, redirect: 'manual' })
    } catch {
      return Response.json({ error: 'server-unreachable' }, { status: 502 })
    }
    const setCookies = upstream.headers.getSetCookie?.() ?? []
    if (setCookies.length && !cred) {
      jar.store(setCookies)
      onCookies?.()
    }

    const out = new Headers()
    upstream.headers.forEach((v, k) => {
      if (!DROP_RESPONSE.has(k.toLowerCase())) out.set(k, rewriteLocation(k, v, origin))
    })
    const type = upstream.headers.get('content-type') ?? ''
    // Auth endpoints hand back absolute URLs (`{ url }`); keep the renderer inside the app.
    if (incoming.pathname.startsWith('/api/auth/') && /json|text/.test(type)) {
      return new Response(rewriteOrigin(await upstream.text(), origin), { status: upstream.status, headers: out })
    }
    return new Response(upstream.body, { status: upstream.status, headers: out })
  }
}

function rewriteLocation(name: string, value: string, origin: string): string {
  return name.toLowerCase() === 'location' ? rewriteOrigin(value, origin) : value
}
