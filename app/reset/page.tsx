import { getCustomization } from '@/lib/customization'
import ResetClient from '@/components/reset/ResetClient'

export default function ResetPage() {
  const { appName } = getCustomization()
  return <ResetClient appName={appName} />
}
