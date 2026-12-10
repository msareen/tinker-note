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
import WorkspaceSwitcher from './local/WorkspaceSwitcher'
import TerminalPanel from './terminal/TerminalPanel'
import { newTerminal } from './terminal/terminalStore'
import type { FileAction, FileActionTarget } from '@/src/host'
import type { LocalWorkspaceInfo } from '../shared/ipc'
import DesktopSection from './DesktopSection'
import Setup from './Setup'
import SignIn from './SignIn'

// Same as the web entry: the editor hooks only report a 401; the shell signs the user out.
setUnauthorizedHandler(({ callbackUrl }) => {
  void import('@/lib/authClient').then(({ signOut }) => signOut({ callbackUrl }))
})

/** The Local-mode actions on a file or folder (tree right-click, the note's ⋯ menu). */
function localFileActions(ws: LocalWorkspaceInfo, platform: string) {
  const reveal = platform === 'darwin' ? 'Reveal in Finder' : platform === 'win32' ? 'Show in File Explorer' : 'Show in File Manager'
  const local = window.tinkerDesktop.local
  return (t: FileActionTarget): FileAction[] => {
    const actions: FileAction[] = [
      { id: 'reveal', label: reveal, run: () => local.reveal(t.path) },
      { id: 'copy-path', label: 'Copy Path', run: () => void local.copyPath(t.path) },
      { id: 'terminal', label: 'Open in Integrated Terminal', run: () => newTerminal(t.path) },
      { id: 'system-terminal', label: 'Open in System Terminal', run: () => void local.openSystemTerminal(t.path) },
    ]
    // A top-level folder of a workspace of several folders can be taken out of it (its files stay on disk).
    if (ws.kind === 'workspace' && t.type === 'folder' && ws.folders?.some((f) => f.label === t.path)) {
      actions.push({ id: 'remove-folder', label: 'Remove Folder from Workspace', run: () => void local.removeFolder(t.path) })
    }
    return actions
  }
}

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
  // The ribbon at the left edge says which mode this window is in, and switches it.
  // Switching goes through the main process, which navigates the window (and lets an
  // unsaved-changes guard veto it), so the items never need to change in place.
  const serverHost = hostOf(settings.serverUrl)
  setHost({
    ...desktopHost,
    activityItems: [
      {
        id: 'online',
        icon: 'cloud',
        active: !ws,
        title: ws
          ? (serverHost ? `Online: switch to ${serverHost}` : 'Online: connect to a server…')
          : `Online: ${serverHost ?? 'server'}`,
        onSelect: async () => { await window.tinkerDesktop.local.close() },
      },
      {
        id: 'local',
        icon: 'disk',
        active: !!ws,
        title: ws ? `Local: ${ws.name}` : 'Local: switch to the notes on this computer',
        onSelect: async () => { await window.tinkerDesktop.local.openDefault() },
      },
    ],
    // In Local mode the file explorer is headed by the open folder, with a menu to open another.
    explorerHeader: ws ? () => <WorkspaceSwitcher workspace={ws} /> : undefined,
    // Where a file lives, and terminals there: every file and folder of the local notes.
    fileActions: ws ? localFileActions(ws, appInfo.platform) : undefined,
    // A workspace of several folders has no top level of its own: new notes go to its first folder.
    newItemParent: ws?.kind === 'workspace' && ws.folders?.length ? () => ws.folders![0].label : undefined,
    bottomPanel: ws ? () => <TerminalPanel /> : undefined,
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
