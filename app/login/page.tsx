import { getCustomization } from '@/lib/customization'
import LoginClient from '@/components/login/LoginClient'

export default function LoginPage() {
  const { appName, loginTagline } = getCustomization()
  return <LoginClient appName={appName} loginTagline={loginTagline} />
}
