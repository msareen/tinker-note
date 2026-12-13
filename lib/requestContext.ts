import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * Request-scoped state for library code that has no `Request` in hand.
 *
 * `requireAuth()`, `logAudit()` and a few others are called as `requireAuth()`
 * with no arguments, and need the caller's `Authorization` header and session
 * cookie. Under Next they read those through `next/headers`; the standalone
 * server wraps every request in `runWithRequest()` and they read them here.
 */
interface RequestScope {
  headers: Headers
  url: string
}

const storage = new AsyncLocalStorage<RequestScope>()

/** Run `fn` with `request`'s headers available to `requestHeaders()`. */
export function runWithRequest<T>(request: Request, fn: () => T): T {
  return storage.run({ headers: request.headers, url: request.url }, fn)
}

/**
 * The current request's headers. Outside a request (scripts, tests) this is an
 * empty `Headers`, never a throw: callers treat "no header" as "no credential".
 */
export async function requestHeaders(): Promise<Headers> {
  return storage.getStore()?.headers ?? new Headers()
}

/** A single cookie from the current request's `Cookie` header, or `undefined`. */
export async function requestCookies(): Promise<Map<string, string>> {
  return parseCookieHeader((await requestHeaders()).get('cookie'))
}

export function parseCookieHeader(header: string | null | undefined): Map<string, string> {
  const jar = new Map<string, string>()
  if (!header) return jar
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq < 0) continue
    const name = part.slice(0, eq).trim()
    if (!name || jar.has(name)) continue
    let value = part.slice(eq + 1).trim()
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1)
    try {
      jar.set(name, decodeURIComponent(value))
    } catch {
      jar.set(name, value)
    }
  }
  return jar
}

/** Synchronous view of the current request (headers + url), or `undefined` outside one. */
export function currentRequest(): { headers: Headers; url: string } | undefined {
  return storage.getStore()
}
