// Accepts any Fetch-API Request (a NextRequest is one).

/**
 * Returns the public origin of the app (e.g. "https://tinkernote.in").
 *
 * Resolution order:
 *   1. `APP_URL` env (explicit override)
 *   2. `NEXTAUTH_URL` env (already configured for OAuth callbacks)
 *   3. `X-Forwarded-Host` + `X-Forwarded-Proto` headers (reverse proxy)
 *   4. The incoming request's own URL (final fallback)
 *
 * Needed when the app runs behind a reverse proxy / Tailscale Funnel: Next.js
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
  if (forwardedHost) {
    return `${forwardedProto ?? 'https'}://${forwardedHost}`
  }

  return new URL(request.url).origin
}

export function appUrl(request: Request, pathAndQuery: string): URL {
  return new URL(pathAndQuery, getAppOrigin(request))
}
