import { redirect } from 'next/navigation'
import { getCustomization } from '@/lib/customization'
import LoginClient from '@/components/login/LoginClient'

export default function LoginPage() {
  if (process.env.AUTH_DISABLED === 'true') {
    redirect('/editor')
  }

  const { appName, loginTagline } = getCustomization()
  return <LoginClient appName={appName} loginTagline={loginTagline} />
}
