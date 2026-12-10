import '../../../src/polyfills'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from '../../../src/App'
import '../../../src/index.css'
import { setBackend, setUnauthorizedHandler } from '@/lib/activeBackend'
import { setDbName } from '@/lib/db'
import { setHost } from '@/src/host'
import { desktopHost } from './desktopHost'
import LocalApp from './local/LocalApp'
import { LocalFsBackend } from './local/LocalFsBackend'
import LocalSection from './local/LocalSection'
import DesktopSection from './DesktopSection'
import Setup from './Setup'
import SignIn from './SignIn'

// Same as the web entry: the editor hooks only report a 401; the shell signs the user out.
setUnauthorizedHandler(({ callbackUrl }) => {
  void import('@/lib/authClient').then(({ signOut }) => signOut({ callbackUrl }))
})

async function boot() {
  const [settings, local, auth] = await Promise.all([window.tinkerDesktop.getSettings(), window.tinkerDesktop.local.getState(), window.tinkerDesktop.auth.getState()])
  const ws = local.workspace

  // Local mode: its own backend and its own caches, decided before anything touches IndexedDB.
  if (ws) {
    setDbName(`tinker-local-${ws.id}`)
    setBackend(new LocalFsBackend(ws.id))
  }
  setHost({
    ...desktopHost,
    settingsSections: [
      ...(ws ? [{ id: 'local', title: 'Local files', render: () => <LocalSection state={local} /> }] : []),
      { id: 'desktop', title: 'Desktop', render: () => <DesktopSection /> },
    ],
  })

  function Root() {
    // The main process switches location by navigating the window, so there is nothing to subscribe to.
    if (ws) return <LocalApp workspace={ws} />
    if (settings.serverUrl === '') return <Setup />
    // Signed in with the browser flow, or the user chose the in-app password form: the web app takes over.
    // Only the entry routes are gated; /login, /register, /reset, /cli-auth … are ordinary pages of the web app.
    const entry = location.pathname === '/' || location.pathname === '/editor'
    if (!entry || auth.credential || localStorage.getItem('desktop-password-signin') === '1') return <App />
    return <SignIn serverUrl={settings.serverUrl} />
  }

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <Root />
    </StrictMode>,
  )
}

void boot()
