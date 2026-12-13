import { useEffect } from 'react'
import OAuthConsentClient from '@/components/oauth/OAuthConsentClient'

export default function OAuthAuthorizeRoute() {
  useEffect(() => {
    document.title = 'Connect an app'
  }, [])
  return <OAuthConsentClient />
}
