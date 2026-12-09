import type { ReactNode } from 'react'
import { SessionProvider } from '@/lib/authClient'

export default function AuthProvider({ children }: { children: ReactNode }) {
  return <SessionProvider>{children}</SessionProvider>
}
