import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { getUserByEmail } from '@/lib/fileSystem'
import PendingClient from '@/components/signup/PendingClient'

export default async function PendingPage() {
  const session = await getSession()
  if (!session?.user?.email) {
    redirect('/login')
  }

  const existing = await getUserByEmail(session.user.email)
  if (!existing) {
    redirect('/signup/complete')
  }
  if (existing.approval === 'approved') redirect('/editor')
  if (existing.approval === 'rejected') redirect('/login?error=Rejected')

  return <PendingClient email={session.user.email} />
}
