import { getAppOrigin } from '@/lib/appUrl'
import { isProxyTrusted } from '@/lib/clientIp'

/**
 * Two cheap checks that run before any route (feature/security-hardening, S-05
 * and S-11): a cap on how much of a request body the server will take in, and a
 * same-origin rule for state-changing requests that rely on the session cookie.
 */

const KB = 1024
const MB = 1024 * KB

/**
 * Largest request body per kind of route. Uploads keep the 100 MB their
 * handlers enforce (plus multipart overhead); everything unauthenticated or
 * security-sensitive is small, and ordinary JSON (notes) gets generous room.
 */
export function bodyLimitFor(pathname: string): number {
  if (pathname.startsWith('/api/auth/') || pathname === '/api/cli-auth') return 64 * KB
  if (pathname.startsWith('/oauth/') || pathname.startsWith('/api/oauth/')) return 16 * KB
  if (pathname === '/api/vault' || pathname.startsWith('/api/vault/')) return 512 * KB
  if (pathname === '/api/keys') return 16 * KB
  if (
    pathname === '/api/media' ||
    pathname === '/api/media/upload' ||
    pathname.startsWith('/api/ai/') ||
    pathname.startsWith('/share-target')
  ) {
    return 110 * MB
  }
  return 32 * MB
}

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function tooLarge(): Response {
  return Response.json({ error: 'Request body too large' }, { status: 413 })
}

/**
 * Returns a `413` when the declared or actual body exceeds the cap for this
 * path. A request that declares no length (chunked) is read up to the cap and
 * handed on as a buffered copy, so a route still sees an ordinary body.
 */
export async function enforceBodyLimit(request: Request): Promise<{ response: Response } | { request: Request }> {
  if (!BODY_METHODS.has(request.method) || !request.body) return { request }
  const limit = bodyLimitFor(new URL(request.url).pathname)

  const declared = request.headers.get('content-length')
  if (declared !== null) {
    const n = Number(declared)
    if (!Number.isFinite(n) || n < 0 || n > limit) return { response: tooLarge() }
    return { request }
  }

  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > limit) {
      void reader.cancel().catch(() => {})
      return { response: tooLarge() }
    }
    chunks.push(value)
  }
  const buffered = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    buffered.set(c, offset)
    offset += c.byteLength
  }
  return { request: new Request(request, { body: buffered }) }
}

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** Public endpoints that ignore the session cookie entirely (`server/oauth.ts`). */
const COOKIELESS_PATHS = new Set(['/oauth/register', '/oauth/token'])

/**
 * A browser attaches the session cookie to a cross-site form post or `fetch`,
 * and `SameSite=Lax` alone leaves gaps (same-site subdomains, GET-with-effect,
 * older browsers). So a state-changing request that authenticates with the
 * cookie must say it came from this app: `Origin` equal to the app origin, or
 * `Sec-Fetch-Site: same-origin`. A browser always sends one of them on these
 * methods; a request with neither is not a browser (curl, a script) and cannot
 * be cross-site forged, so it passes. Requests with a bearer assertion are not
 * cookie-authenticated and are exempt.
 */
export function isCrossOriginWrite(request: Request): boolean {
  if (!UNSAFE_METHODS.has(request.method)) return false
  if (request.headers.get('authorization')?.toLowerCase().startsWith('bearer ')) return false
  // The OAuth client endpoints never read the cookie, so there is nothing to forge;
  // a browser-based MCP client calls them from its own origin.
  if (COOKIELESS_PATHS.has(new URL(request.url).pathname)) return false

  const site = request.headers.get('sec-fetch-site')
  if (site && site !== 'same-origin' && site !== 'none') return true

  const origin = request.headers.get('origin')
  if (origin === null) return false
  if (origin === 'null') return true
  let parsed: URL
  try {
    parsed = new URL(origin)
  } catch {
    return true
  }
  if (parsed.origin === getAppOrigin(request)) return false
  if (parsed.origin === new URL(request.url).origin) return false
  // A request that arrives with this very Host header was addressed to us, so an
  // Origin on that host is us too (behind a tunnel the URL says localhost).
  const host = (isProxyTrusted() ? request.headers.get('x-forwarded-host') : null) ?? request.headers.get('host')
  if (host && parsed.host === host) return false
  return true
}
