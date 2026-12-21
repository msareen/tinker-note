// Accepts any Fetch-API Request (a NextRequest is one).
import { isProxyTrusted } from './clientIp'

/**
 * Returns the public origin of the app (e.g. "https://tinkernote.in").
 *
 * Resolution order:
 *   1. `APP_URL` env (explicit override)
 *   2. `NEXTAUTH_URL` env (already configured for OAuth callbacks)
 *   3. `X-Forwarded-Host` + `X-Forwarded-Proto` headers (reverse proxy) — only
 *      when `TRUST_PROXY` says a proxy we run sets them; otherwise any client
 *      could point the app's own redirects and links at another site
 *   4. The incoming request's own URL (final fallback)
 *
 * Needed when the app runs behind a reverse proxy / Tailscale Funnel: the server
 * sees the internal `http://localhost:3000` URL, but redirects must land on
 * the public domain the user actually visits.
 */
export function getAppOrigin(request: Request): string {
  const explicit = process.env.APP_URL || process.env.NEXTAUTH_URL
  if (explicit) {
    try {
      return new URL(explicit).origin
    } catch {
      // fall through
    }
  }

  const forwardedHost = request.headers.get('x-forwarded-host')
  const forwardedProto = request.headers.get('x-forwarded-proto')
  if (forwardedHost && isProxyTrusted()) {
    return `${forwardedProto ?? 'https'}://${forwardedHost}`
  }

  return new URL(request.url).origin
}

export function appUrl(request: Request, pathAndQuery: string): URL {
  return new URL(pathAndQuery, getAppOrigin(request))
}

/**
 * A share link as the public sees it: the app's public origin, not the address this request came
 * in on (the remote MCP service calls in on 127.0.0.1).
 */
export function publicShareUrl(request: Request, token: string): string {
  return `${getAppOrigin(request)}/share/${encodeURIComponent(token)}`
}
