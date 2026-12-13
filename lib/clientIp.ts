import { isIP } from 'node:net'

/**
 * Who is calling, for rate limiting and for deciding whether a request really
 * was https. A forwarded header is only evidence when a proxy we run put it
 * there: a client can send any `X-Forwarded-For` it likes. So the default is the
 * socket address (what `Bun.serve` reports), and forwarded headers count only
 * when the operator says so with `TRUST_PROXY`:
 *
 *   TRUST_PROXY=none          (default) socket address only
 *   TRUST_PROXY=cloudflare    `CF-Connecting-IP`, set by Cloudflare. Use it only
 *                             when the server cannot be reached except through
 *                             Cloudflare (a tunnel; bind to loopback otherwise)
 *   TRUST_PROXY=<n>           `n` proxies sit in front: take the n-th address
 *                             from the right of `X-Forwarded-For` (the one the
 *                             outermost trusted proxy saw), never the left-most,
 *                             which the client controls
 *
 * (feature/security-hardening, S-05 / decision H7.)
 */

const sockets = new WeakMap<Request, string>()

/** Called by the server entry point with the peer address of the connection. */
export function setSocketIp(request: Request, ip: string | null | undefined): void {
  if (ip) sockets.set(request, ip)
}

export type TrustMode = { kind: 'none' } | { kind: 'cloudflare' } | { kind: 'hops'; n: number }

export function trustMode(): TrustMode {
  const raw = (process.env.TRUST_PROXY ?? '').trim().toLowerCase()
  if (raw === 'cloudflare') return { kind: 'cloudflare' }
  const n = /^\d+$/.test(raw) ? Number(raw) : 0
  return n > 0 ? { kind: 'hops', n } : { kind: 'none' }
}

/** `true` when forwarded headers (`X-Forwarded-Host`/`-Proto`) may be believed. */
export function isProxyTrusted(): boolean {
  return trustMode().kind !== 'none'
}

/** `true` when this request reached us over https: directly, or per a trusted proxy. */
export function requestIsHttps(request: { url?: string; headers: Headers }): boolean {
  try {
    if (request.url && new URL(request.url).protocol === 'https:') return true
  } catch {
    /* ignore */
  }
  if (!isProxyTrusted()) return false
  const proto = request.headers.get('x-forwarded-proto')?.split(',').pop()?.trim().toLowerCase()
  return proto === 'https'
}

const validIp = (s: string | undefined | null): s is string => !!s && isIP(s.trim()) !== 0

export function getClientIp(request: Request): string {
  const socket = sockets.get(request)
  const fallback = socket ?? 'unknown'
  const mode = trustMode()

  if (mode.kind === 'cloudflare') {
    const cf = request.headers.get('cf-connecting-ip')?.trim()
    return validIp(cf) ? cf : fallback
  }
  if (mode.kind === 'hops') {
    const parts = (request.headers.get('x-forwarded-for') ?? '').split(',').map((p) => p.trim()).filter(Boolean)
    const hop = parts.length >= mode.n ? parts[parts.length - mode.n] : undefined
    return validIp(hop) ? hop : fallback
  }
  return fallback
}
