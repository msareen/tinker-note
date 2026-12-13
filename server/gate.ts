import { decodeCurrentSessionToken, sessionTokenFromCookies } from '@/lib/auth'
import { parseCookieHeader } from '@/lib/requestContext'
import { logApi } from '@/lib/logger'
import { appUrl } from '@/lib/appUrl'

/**
 * The auth gate that used to be Next's `proxy.ts`. The public-route table is
 * copied verbatim (one row per rule, each covered by `gate.test.ts`).
 *
 * This only answers "is there a decodable session?": whether the account is
 * approved is enforced by `requireAuth()` in every handler and by the page
 * guards in `server/pages/guards.ts`, exactly as before.
 */

export interface PublicRule {
  /** Human label, shown in test names. */
  name: string
  match: (pathname: string, method: string) => boolean
}

const exact = (p: string) => (pathname: string) => pathname === p
const prefix = (p: string) => (pathname: string) => pathname.startsWith(p)

export const PUBLIC_RULES: PublicRule[] = [
  // Remote MCP, forwarded to `tinkernote mcp --http`. It authenticates each
  // request itself (a remote-mcp bearer key); a login redirect would only
  // confuse MCP clients.
  { name: 'remote MCP', match: (p) => p === '/mcp' || p === '/mcp/health' },
  // OAuth for web connectors (`server/oauth.ts`). Discovery documents are public by
  // design; registration and the token endpoint authenticate the *client* themselves
  // (PKCE, a client secret, a one-time code). The consent page `/oauth/authorize`
  // is deliberately NOT here: it needs a signed-in user, so the gate sends a
  // visitor to /login and back with the query string intact.
  {
    name: 'oauth discovery',
    match: (p, m) => p.startsWith('/.well-known/oauth-') && (m === 'GET' || m === 'HEAD' || m === 'OPTIONS'),
  },
  {
    name: 'oauth register and token',
    // GET is let through only to be answered `405 Allow: POST` (server/oauth.ts),
    // not bounced to /login, which confused anyone checking the URL in a browser.
    match: (p, m) => (p === '/oauth/register' || p === '/oauth/token') && (m === 'POST' || m === 'OPTIONS' || m === 'GET' || m === 'HEAD'),
  },
  // Root — the page guard does the session-aware redirect.
  { name: 'root', match: exact('/') },
  // Public blog and discover routes — no auth needed.
  { name: 'blog pages', match: prefix('/blog') },
  { name: 'discover', match: exact('/discover') },
  { name: 'blog list API', match: (p, m) => p === '/api/blog' && m === 'GET' },
  { name: 'blog post API', match: (p, m) => p === '/api/blog/post' && m === 'GET' },
  // Public share links — the token is the auth.
  { name: 'share pages', match: prefix('/share/') },
  { name: 'blog media', match: (p, m) => p.startsWith('/api/blog/media') && m === 'GET' },
  // Public sign-up landing (the Google gate is on /signup/complete and /pending).
  { name: 'signup', match: exact('/signup') },
  // Public password-account registration page. POST /api/auth/salt and
  // /api/auth/register live under /api/auth/*, which is not gated at all.
  { name: 'register', match: exact('/register') },
  // Admin password reset: the one-time token in the link's #fragment is the authority.
  { name: 'reset', match: exact('/reset') },
  // Capability probe for the CLI's browser login. Returns no account data.
  { name: 'cli-auth probe', match: (p, m) => p === '/api/cli-auth' && m === 'GET' },
]

/**
 * Paths the old middleware matcher excluded entirely: the login page, the auth
 * endpoints (they gate themselves), and the static shell. Prefix matches, as
 * the matcher's negative lookahead was.
 */
const UNGATED_PREFIXES = ['/login', '/api/auth', '/assets/', '/favicon.ico', '/manifest.json', '/sw.js', '/registerSW.js', '/icons', '/workbox-']

export function isUngated(pathname: string): boolean {
  return UNGATED_PREFIXES.some((p) => pathname.startsWith(p))
}

export function isPublic(pathname: string, method: string): boolean {
  return PUBLIC_RULES.some((r) => r.match(pathname, method))
}

export type GateDecision =
  | { kind: 'pass' }
  | { kind: 'unauthorized-json' }
  | { kind: 'redirect-login'; location: string }

/** Pure decision, given whether the request carries a valid session. */
export function decideGate(opts: {
  pathname: string
  search: string
  method: string
  hasBearer: boolean
  hasSession: boolean
}): GateDecision {
  const { pathname, search, method, hasBearer, hasSession } = opts
  // Programmatic access: an Ed25519 bearer assertion is verified at the route
  // level by requireAuth(), so let it through the gate.
  if (pathname.startsWith('/api/') && hasBearer) return { kind: 'pass' }
  if (isUngated(pathname) || isPublic(pathname, method)) return { kind: 'pass' }
  if (hasSession) return { kind: 'pass' }
  if (pathname.startsWith('/api/')) return { kind: 'unauthorized-json' }
  const login = new URL('/login', 'http://x')
  // Keep the query string: /cli-auth carries the CLI's request in it, and it
  // must survive the detour through sign-in.
  login.searchParams.set('callbackUrl', pathname + search)
  return { kind: 'redirect-login', location: login.pathname + login.search }
}

export async function gate(request: Request): Promise<Response | null> {
  const url = new URL(request.url)
  const hasBearer = request.headers.get('authorization')?.startsWith('Bearer ') ?? false
  // Only decode when the decision depends on it.
  let hasSession = false
  if (!(hasBearer && url.pathname.startsWith('/api/')) && !isUngated(url.pathname) && !isPublic(url.pathname, request.method)) {
    const jar = parseCookieHeader(request.headers.get('cookie'))
    hasSession = (await decodeCurrentSessionToken(sessionTokenFromCookies(jar))) !== null
  }
  const decision = decideGate({
    pathname: url.pathname,
    search: url.search,
    method: request.method,
    hasBearer,
    hasSession,
  })
  if (decision.kind === 'pass') return null
  if (decision.kind === 'unauthorized-json') {
    logApi(request.method, url.pathname, undefined, 401, 'Unauthorized')
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }
  return new Response(null, { status: 307, headers: { location: appUrl(request, decision.location).toString() } })
}
