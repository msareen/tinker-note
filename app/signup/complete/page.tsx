import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { getUserByEmail } from '@/lib/fileSystem'
import SignupCompleteClient from '@/components/signup/SignupCompleteClient'

export default async function SignupCompletePage() {
  const session = await getSession()
  if (!session?.user?.email) {
    redirect('/signup')
  }

  const existing = await getUserByEmail(session.user.email)
  if (existing) {
    if (existing.approval === 'approved') redirect('/editor')
    if (existing.approval === 'pending') redirect('/pending')
    if (existing.approval === 'rejected') redirect('/login?error=Rejected')
  }

  return (
    <SignupCompleteClient
      email={session.user.email}
      name={session.user.name ?? ''}
    />
  )
}
