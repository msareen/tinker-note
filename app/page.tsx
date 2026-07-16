import { redirect } from 'next/navigation'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { approvalRedirectFor } from '@/lib/approvalRedirect'

export default async function Home() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.email) redirect('/discover')

  // A session alone isn't enough — new users must finish sign-up and
  // unapproved users belong on /pending, not in the editor.
  const dest = await approvalRedirectFor(session.user.email)
  redirect(dest ?? '/editor')
}
