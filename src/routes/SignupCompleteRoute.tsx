import SignupCompleteClient from '@/components/signup/SignupCompleteClient'
import { useSession } from '@/lib/authClient'

export default function SignupCompleteRoute() {
  const { data: session } = useSession()
  if (!session?.user?.email) return null
  return <SignupCompleteClient email={session.user.email} name={session.user.name ?? ''} />
}
