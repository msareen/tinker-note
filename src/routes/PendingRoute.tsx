import PendingClient from '@/components/signup/PendingClient'
import { useSession } from '@/lib/authClient'

export default function PendingRoute() {
  const { data: session } = useSession()
  if (!session?.user?.email) return null
  return <PendingClient email={session.user.email} />
}
