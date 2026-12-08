import { getToken } from 'next-auth/jwt'
import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { logApi } from '@/lib/logger'

export default async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl

  // Programmatic CLI access: requests carrying an RS256 bearer assertion are
  // verified at the route level by requireAuth() (RSA verify isn't available in
  // the edge runtime), so let them pass the middleware gate here.
  if (
    pathname.startsWith('/api/') &&
    req.headers.get('authorization')?.startsWith('Bearer ')
  ) {
    return NextResponse.next()
  }

  // Remote MCP, forwarded to `tinkernote mcp --http` by next.config.js when
  // MCP_PORT is set. It authenticates each request itself (a remote-mcp
  // bearer key), and the app checks that key again on every API call it makes;
  // a login redirect here would only confuse MCP clients.
  if (pathname === '/mcp' || pathname === '/mcp/health') return NextResponse.next()

  // Root — let app/page.tsx handle the session-aware redirect
  if (pathname === '/') return NextResponse.next()

  // Public blog and discover routes — no auth needed
  if (pathname.startsWith('/blog')) return NextResponse.next()
  if (pathname === '/discover') return NextResponse.next()
  if (pathname === '/api/blog' && req.method === 'GET') return NextResponse.next()
  if (pathname === '/api/blog/post' && req.method === 'GET') return NextResponse.next()

  // Public share links — token is the auth
  if (pathname.startsWith('/share/')) return NextResponse.next()
  if (pathname.startsWith('/api/blog/media') && req.method === 'GET') return NextResponse.next()

  // Public sign-up landing (Google auth gate is on /signup/complete and /pending)
  if (pathname === '/signup') return NextResponse.next()

  // Public password-account registration page. The actual API routes
  // (POST /api/auth/salt, POST /api/auth/register) never reach this
  // middleware at all — config.matcher below already excludes all of
  // /api/auth/* (originally just for NextAuth's own [...nextauth] routes),
  // so they need no separate whitelisting here. PUT /api/auth/password is
  // also under that exclusion but is not public — it gates itself with
  // requireAuth() at the route level instead, the same belt-and-suspenders
  // pattern every other route uses.
  if (pathname === '/register') return NextResponse.next()

  // Admin password reset for a server-managed account: the one-time token in
  // the link's #fragment is the authority (POST /api/auth/reset, under the
  // already-excluded /api/auth/*). The page itself holds nothing.
  if (pathname === '/reset') return NextResponse.next()

  // Capability probe for the CLI's browser login: tells `tinkernote auth`
  // whether this server has the /cli-auth page before it opens a browser.
  // Returns no account data.
  if (pathname === '/api/cli-auth' && req.method === 'GET') return NextResponse.next()

  const token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET })

  if (!token) {
    if (req.nextUrl.pathname.startsWith('/api/')) {
      logApi(req.method, req.nextUrl.pathname, undefined, 401, 'Unauthorized')
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const loginUrl = new URL('/login', req.url)
    // Keep the query string: /cli-auth carries the CLI's request in it, and
    // it must survive the detour through sign-in.
    loginUrl.searchParams.set('callbackUrl', req.nextUrl.pathname + req.nextUrl.search)
    return NextResponse.redirect(loginUrl)
  }

  return NextResponse.next()
}

export const config = {
  matcher: [
    '/((?!login|api/auth|_next/static|_next/image|favicon\\.ico|manifest\\.json|sw\\.js|icons|workbox-).*)',
  ],
}
