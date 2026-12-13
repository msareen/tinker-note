import { getSession } from '@/lib/auth'
import { getUserByEmail } from '@/lib/fileSystem'
import { approvalRedirectFor } from '@/lib/approvalRedirect'
import { appUrl } from '@/lib/appUrl'

/**
 * Server-side redirects that used to live in the Next page and layout server
 * components. They run before the SPA shell is served, so a signed-out or
 * unapproved visitor never gets (or flashes) the app.
 *
 * Returns a redirect `Response`, or `null` to serve the shell.
 */
export async function guardPage(request: Request, pathname: string): Promise<Response | null> {
  const redirect = (to: string) => new Response(null, { status: 307, headers: { location: appUrl(request, to).toString() } })

  switch (pathname) {
    case '/': {
      const session = await getSession()
      if (!session?.user?.email) return redirect('/discover')
      // A session alone isn't enough: new users must finish sign-up and
      // unapproved users belong on /pending, not in the editor.
      return redirect((await approvalRedirectFor(session.user.email)) ?? '/editor')
    }

    case '/editor': {
      // Only approved members may load the app shell. Without this a signed-in
      // but unapproved user reaches the editor, /api/files answers 401/403,
      // and the client misreads it as being offline.
      const session = await getSession()
      if (!session?.user?.email) return redirect('/login')
      const dest = await approvalRedirectFor(session.user.email)
      return dest ? redirect(dest) : null
    }

    case '/signup/complete': {
      const session = await getSession()
      if (!session?.user?.email) return redirect('/signup')
      const existing = await getUserByEmail(session.user.email)
      if (existing) {
        if (existing.approval === 'approved') return redirect('/editor')
        if (existing.approval === 'pending') return redirect('/pending')
        if (existing.approval === 'rejected') return redirect('/login?error=Rejected')
      }
      return null
    }

    case '/pending': {
      const session = await getSession()
      if (!session?.user?.email) return redirect('/login')
      const existing = await getUserByEmail(session.user.email)
      if (!existing) return redirect('/signup/complete')
      if (existing.approval === 'approved') return redirect('/editor')
      if (existing.approval === 'rejected') return redirect('/login?error=Rejected')
      return null
    }

    case '/blog':
      return redirect('/discover')

    default:
      return null
  }
}

/** The pages the SPA renders. Anything else is a 404 (e.g. `/editor/<path>`). */
export const SPA_ROUTES = new Set([
  '/editor',
  '/login',
  '/register',
  '/reset',
  '/cli-auth',
  '/oauth/authorize',
  '/signup',
  '/signup/complete',
  '/pending',
])
