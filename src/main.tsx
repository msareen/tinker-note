import './polyfills'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './index.css'
import { setUnauthorizedHandler } from '@/lib/activeBackend'
// Static: the app shell already imports the auth client (AuthProvider, login), so a dynamic import
// here couldn't split it into its own chunk anyway.
import { signOut } from '@/lib/authClient'

// The connected (web) shell signs the user out when the server stops accepting
// the session; the editor hooks only report it.
setUnauthorizedHandler(({ callbackUrl }) => {
  void signOut({ callbackUrl })
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
