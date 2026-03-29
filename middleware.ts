import { getToken } from 'next-auth/jwt'
import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { logApi } from '@/lib/logger'

export async function middleware(req: NextRequest) {
  if (process.env.AUTH_DISABLED === 'true') {
    return NextResponse.next()
  }

  const token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET })

  if (!token) {
    if (req.nextUrl.pathname.startsWith('/api/')) {
      logApi(req.method, req.nextUrl.pathname, undefined, 401, 'Unauthorized')
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const loginUrl = new URL('/login', req.url)
    loginUrl.searchParams.set('callbackUrl', req.nextUrl.pathname)
    return NextResponse.redirect(loginUrl)
  }

  return NextResponse.next()
}

export const config = {
  matcher: [
    '/((?!login|api/auth|_next/static|_next/image|favicon\\.ico|manifest\\.json|sw\\.js|icons|workbox-).*)',
  ],
}
