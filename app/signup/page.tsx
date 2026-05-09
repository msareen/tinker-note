import { getCustomization } from '@/lib/customization'
import SignupClient from '@/components/signup/SignupClient'

export default function SignupPage() {
  const { appName } = getCustomization()
  return <SignupClient appName={appName} />
}
