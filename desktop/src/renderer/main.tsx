import '../../../src/polyfills'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from '../../../src/App'
import '../../../src/index.css'
import { setBackend, setUnauthorizedHandler } from '@/lib/activeBackend'
import { setDbName } from '@/lib/db'
import { setHost } from '@/src/host'
import { runNoteCommand } from '@/lib/print/noteCommands'
import { desktopHost } from './desktopHost'
import LocalApp from './local/LocalApp'
import { LocalFsBackend } from './local/LocalFsBackend'
import WorkspaceSwitcher from './local/WorkspaceSwitcher'
import { terminalPlugin } from './terminal/terminalPlugin'
import { desktopShellPlugin } from './desktopPlugin'
import Setup from './Setup'
import SignIn from './SignIn'

// Same as the web entry: the editor hooks only report a 401; the shell signs the user out.
setUnauthorizedHandler(({ callbackUrl }) => {
  void import('@/lib/authClient').then(({ signOut }) => signOut({ callbackUrl }))
})

function hostOf(url: string): string | null {
  if (!url) return null
  try { return new URL(url).host } catch { return url }
}

async function boot() {
  const [settings, local, auth, appInfo] = await Promise.all([window.tinkerDesktop.getSettings(), window.tinkerDesktop.local.getState(), window.tinkerDesktop.auth.getState(), window.tinkerDesktop.getAppInfo()])
  const ws = local.workspace

  // Local mode: its own backend and its own caches, decided before anything touches IndexedDB.
  if (ws) {
    setDbName(`tinker-local-${ws.id}`)
    setBackend(new LocalFsBackend(ws.id))
  }
  const serverHost = hostOf(settings.serverUrl)
  setHost({
    ...desktopHost,
    // Mode buttons, settings sections and file actions: one core plugin (desktopPlugin.tsx).
    plugins: [desktopShellPlugin({ ws, serverHost, platform: appInfo.platform, local }), terminalPlugin],
    // In Local mode the file explorer is headed by the open folder, with a menu to open another.
    explorerHeader: ws ? () => <WorkspaceSwitcher workspace={ws} /> : undefined,
    // A workspace of several folders has no top level of its own: new notes go to its first folder.
    newItemParent: ws?.kind === 'workspace' && ws.folders?.length ? () => ws.folders![0].label : undefined,
  })
  // File → Print… / Export to PDF…: the open note's header does the work (lib/print/noteCommands.ts).
  window.tinkerDesktop.onMenuCommand((id) => {
    if (id === 'print' || id === 'export-pdf') runNoteCommand(id)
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
