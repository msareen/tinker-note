import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { approvalRedirectFor } from '@/lib/approvalRedirect'

// Server-side gate for the editor: only approved members may load the app
// shell. Without this, a signed-in but unapproved user reaches the editor,
// /api/files answers 401/403, and the client misreads it as being offline.
export default async function EditorLayout({ children }: { children: React.ReactNode }) {
  if (process.env.AUTH_DISABLED === 'true') return children

  const session = await getSession()
  if (!session?.user?.email) redirect('/login')

  const dest = await approvalRedirectFor(session.user.email)
  if (dest) redirect(dest)

  return children
}
