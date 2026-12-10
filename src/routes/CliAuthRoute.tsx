import { useEffect } from 'react'
import CliAuthClient from '@/components/cliAuth/CliAuthClient'

export default function CliAuthRoute() {
  useEffect(() => {
    document.title = 'Authorize the tinkernote CLI'
  }, [])
  return <CliAuthClient />
}
