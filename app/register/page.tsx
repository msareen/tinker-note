import { getCustomization } from '@/lib/customization'
import RegisterClient from '@/components/register/RegisterClient'

export default function RegisterPage() {
  const { appName } = getCustomization()
  return <RegisterClient appName={appName} />
}
