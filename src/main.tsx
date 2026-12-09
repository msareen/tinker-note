import './polyfills'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './index.css'
import { setUnauthorizedHandler } from '@/lib/activeBackend'

// The connected (web) shell signs the user out when the server stops accepting
// the session; the editor hooks only report it.
setUnauthorizedHandler(({ callbackUrl }) => {
  void import('@/lib/authClient').then(({ signOut }) => signOut({ callbackUrl }))
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
