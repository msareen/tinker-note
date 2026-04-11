import { getCustomization } from '@/lib/customization'
import LoginClient from '@/components/login/LoginClient'

export default function LoginPage() {
  const { appName, loginTagline, telegramBotName, telegramBotUrl } = getCustomization()
  return (
    <LoginClient
      appName={appName}
      loginTagline={loginTagline}
      telegramBotName={telegramBotName}
      telegramBotUrl={telegramBotUrl}
    />
  )
}
