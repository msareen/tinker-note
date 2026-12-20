import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, Menu, net, nativeTheme, protocol, safeStorage, screen, session, shell } from 'electron'
import { createAuth } from './authIpc'
import { CredentialStore } from './credentials'
import { parseCliFlags, withoutAppFlags } from './cliFlags'
import { createLocalController, registerLocalIpc } from './local/localIpc'
import { extractOpenPaths } from './local/openArgs'
import { LocalSession } from './local/session'
import { NotesDirSchema, ServerUrlSchema, APP_ORIGIN, APP_SCHEME } from '../shared/ipc'
import { isAssetPath, isServerOnlyPath, resolveAppFile } from './appPaths'
import { registerIpc } from './ipc'
import { renderPdf } from './pdf'
import { safePdfName } from './pdfName'
import { PDF_FOOTER_TEMPLATE } from '@/lib/print/printTemplate'
import { Logger } from './logger'
import { buildMenuTemplate } from './menu'
import { createProxy, isProxiedPath } from './proxy'
import { decideNavigation, isPermissionAllowed, WEB_PREFERENCES, withSecurityHeaders } from './security'
import { SettingsStore } from './settingsStore'
import { Channels } from '../shared/channels'
import { registerTerminals } from './terminal'
import { createUpdater } from './updater'
import { createUpdateFlow } from './updateFlow'
import { sanitizeBounds, type Bounds } from './windowState'

// Test hook: absent from a packaged build (`!app.isPackaged`), so a release can't be driven this way.
const E2E = !app.isPackaged && process.env.TINKER_E2E === '1'
if (E2E && process.env.TINKER_USER_DATA) app.setPath('userData', process.env.TINKER_USER_DATA)

// Must run before `ready`: makes `app://` behave like https (IndexedDB, crypto.subtle, fetch, streaming).
protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
])

const rendererDir = path.join(__dirname, '../renderer')
// The Tinker Note logo for the window and taskbar. A packaged Windows/macOS build also has it
// baked into the executable, but the dev app (plain electron.exe) and Linux need it set here.
const appIcon = path.join(__dirname, '../../resources/icon.png')
let terminals: { killAll: () => void } | null = null

/**
 * Every "open this in the system browser" goes through here: sign-in, https links the
 * navigation lock hands off, the Help menu and the renderer's openExternal. Under test
 * (`TINKER_E2E_OPEN_FILE`) the URL is appended to that file instead, so a test run never
 * opens the developer's browser.
 */
async function openInBrowser(url: string): Promise<void> {
  if (E2E && process.env.TINKER_E2E_OPEN_FILE) fs.appendFileSync(process.env.TINKER_E2E_OPEN_FILE, `${url}\n`)
  else await shell.openExternal(url)
}
let mainWindow: BrowserWindow | null = null
/** Paths the OS asked us to open before the window exists (macOS `open-file` fires before `ready`). */
const pendingOpen: string[] = []
let openPathNow: ((p: string) => void) | null = null
/** Set once the app is ready: opens a window if none is left (macOS keeps the app alive with no windows). */
let ensureWindow: (() => void) | null = null
function requestOpen(p: string) {
  ensureWindow?.()
  if (openPathNow) openPathNow(p)
  else pendingOpen.push(p)
}
// macOS: must be registered before `ready`.
app.on('open-file', (event, p) => {
  event.preventDefault()
  requestOpen(p)
})

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', (_e, argv, cwd) => {
    for (const p of extractOpenPaths(withoutAppFlags(argv, app.isPackaged), cwd, { packaged: app.isPackaged, appPath: app.getAppPath() })) requestOpen(p)
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })
  void start()
}

async function start() {
  await app.whenReady()
  if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(appIcon)
  const userData = app.getPath('userData')
  const logger = new Logger(path.join(userData, 'logs'))
  const settings = new SettingsStore(path.join(userData, 'settings.json'))
  const stateFile = path.join(userData, 'window-state.json')
  // Secrets (the API credential, session cookies) are encrypted with the OS keychain; without one they stay in memory.
  const creds = new CredentialStore(path.join(userData, 'credentials.bin'), {
    // On Linux without a keyring Electron falls back to a fixed, built-in key ("basic_text"): that is not protection.
    available: () => safeStorage.isEncryptionAvailable() && !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend?.() === 'basic_text'),
    encrypt: (p) => safeStorage.encryptString(p),
    decrypt: (b) => safeStorage.decryptString(b),
  })
  const jar = creds.jar
  // Command-line options (see cliFlags.ts) override the matching setting for this run; --server is the same as connecting.
  const { flags } = parseCliFlags(process.argv.slice(app.isPackaged ? 1 : 2))
  if (flags.server) {
    const parsed = ServerUrlSchema.safeParse(flags.server)
    if (!parsed.success) logger.warn('ignored --server: not a valid server URL')
    else if (parsed.data !== settings.get().serverUrl) {
      creds.clearAll() // a different server means different accounts
      settings.set({ serverUrl: parsed.data })
    }
  }
  const auth = createAuth({ notify: (message) => void dialog.showMessageBox({ type: 'warning', title: 'Tinker Note', message: 'Server is out of date', detail: message }), settings, creds, logger, window: () => mainWindow, openExternal: openInBrowser, fetch: ((i: RequestInfo | URL, init?: RequestInit) => net.fetch(i instanceof URL ? i.toString() : i, init)) as typeof fetch })
  const updater = createUpdater({ packaged: app.isPackaged, logger })
  const updateFlow = createUpdateFlow({
    engine: updater,
    currentVersion: app.getVersion(),
    ui: {
      choose: async ({ message, detail, buttons }) => {
        const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined
        const opts = { type: 'info' as const, title: 'Tinker Note', message, detail, buttons, defaultId: 0, cancelId: buttons.length - 1 }
        const { response } = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
        return response
      },
      notify: async ({ message, detail, error }) => {
        const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined
        const opts = { type: error ? ('warning' as const) : ('info' as const), title: 'Tinker Note', message, detail }
        if (win) await dialog.showMessageBox(win, opts)
        else await dialog.showMessageBox(opts)
      },
      progress: (fraction) => mainWindow?.setProgressBar(fraction === null ? -1 : fraction),
    },
  })
  const proxy = createProxy({ credential: () => auth.credential(), signOut: () => auth.signOut(), onCookies: () => creds.persistJar(), fetch: ((input: RequestInfo | URL, init?: RequestInit) => net.fetch(input instanceof URL ? input.toString() : input, init)) as typeof fetch, jar, serverOrigin: () => settings.get().serverUrl })
  logger.info(`start v${app.getVersion()} packaged=${app.isPackaged}`)

  // Crash reporting stays off: nothing is collected or uploaded.
  nativeTheme.themeSource = 'system'

  // The SPA is served from `app://`; /api/* goes through the proxy so the renderer never needs CORS.
  const local = new LocalSession({ userData, trash: (p) => shell.trashItem(p) })
  // Where "nothing asked for" opens. A test run keeps it inside its throwaway profile; TINKER_DEFAULT_NOTES_DIR overrides everywhere.
  const flagDir = flags.notesDir && NotesDirSchema.safeParse(flags.notesDir).success ? flags.notesDir : ''
  const defaultDir = E2E && process.env.TINKER_USER_DATA ? path.join(userData, 'Tinker Notes') : path.join(app.getPath('documents'), 'Tinker Notes')
  // A folder the user chose (--notes-dir, Settings → Desktop, or the env override) beats "the one used last".
  const pinnedDir = process.env.TINKER_DEFAULT_NOTES_DIR || flagDir || settings.get().notesDir || undefined
  const localCtl = createLocalController({ session: local, logger, window: () => mainWindow, defaultDir, pinnedDir })
  openPathNow = (p) => void localCtl.openPath(p)
  // Integrated terminals: in Local mode inside the open location, while connected in the home folder after a native confirmation; leaving it (or reloading) ends them.
  terminals = registerTerminals({
    window: () => mainWindow,
    logger,
    localOpen: () => local.root !== null,
    resolveCwd: (rel) => local.absolutePath(rel),
    onlineCwd: () => app.getPath('home'),
    // Connected mode: ask natively. A test run answers for itself (TINKER_E2E_TERMINAL=deny refuses).
    confirmOnline: async () => {
      if (E2E) return process.env.TINKER_E2E_TERMINAL !== 'deny'
      if (settings.get().terminalTrusted) return true // the user chose "Always allow" in this very dialog
      const win = mainWindow
      const opts = {
        type: 'warning' as const,
        buttons: ['Open Terminal', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        title: 'Open a terminal?',
        message: 'Open a terminal on this computer?',
        detail: 'A terminal runs commands as you, with access to all your files. Continue only if you asked for it.',
        checkboxLabel: 'Always allow terminals (can be changed in Settings → Desktop)',
        checkboxChecked: false,
      }
      const { response, checkboxChecked } = win && !win.isDestroyed() ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
      if (response === 0 && checkboxChecked) settings.trustTerminal()
      return response === 0
    },
  })
  // Cold start: whatever the OS passed (a double-clicked file, a folder) opens before the first load.
  const appPath = app.getAppPath()
  for (const p of [...extractOpenPaths(withoutAppFlags(process.argv, app.isPackaged), process.cwd(), { packaged: app.isPackaged, appPath }), ...pendingOpen.splice(0)]) localCtl.openAtStart(p)
  // Nothing was opened and (no server is configured, or --local): start in Local mode rather than on a server screen.
  if (!local.info.workspace && (flags.local || settings.get().serverUrl === '')) {
    const dir = localCtl.startFolder()
    if (dir) localCtl.openAtStart(dir)
  }

  const handler = async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    if (url.hostname !== 'tinker') return new Response('Not found', { status: 404 })
    // Same CSP and nosniff as a file of the app: the server's JSON or an attachment must not be able to run as a page.
    if (isProxiedPath(url.pathname)) return withHeaders(await proxy(request))
    if (isServerOnlyPath(url.pathname)) return withHeaders(new Response('Not found', { status: 404 }))
    if (url.pathname === '/') return Response.redirect(`${APP_ORIGIN}/editor`, 302)
    // A neutral page to navigate to first when switching location: leaving the editor runs its unsaved-changes guard.
    if (url.pathname === '/__blank') return withHeaders(new Response('<!doctype html><title>Tinker Note</title>', { headers: { 'content-type': 'text/html' } }))
    let file = resolveAppFile(rendererDir, url.pathname)
    if (!file) return withHeaders(new Response('Not found', { status: 404 }))
    const exists = fs.existsSync(file) && fs.statSync(file).isFile()
    if (!exists) {
      if (isAssetPath(url.pathname)) {
        // Local mode: a relative image/audio/video in a note resolves against the opened folder.
        const media = localMediaFile(local, url.pathname)
        if (media) return withHeaders(await net.fetch(pathToFileURL(media).toString()))
        return withHeaders(new Response('Not found', { status: 404 }))
      }
      file = path.join(rendererDir, 'index.html') // client route: the shell renders it (unknown ones show 404 in-app)
    }
    return withHeaders(await net.fetch(pathToFileURL(file).toString()))
  }
  protocol.handle(APP_SCHEME, handler)

  // Permissions: deny everything except clipboard and the microphone (voice notes), and only for our own page.
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(isPermissionAllowed(permission, wc.getURL())))
  session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) => isPermissionAllowed(permission, origin))

  auth.register()
  registerLocalIpc({ session: local, logger, window: () => mainWindow, defaultDir, pinnedDir }, localCtl)
  registerIpc({
    settings,
    logger,
    appInfo: () => ({ version: app.getVersion(), platform: process.platform as 'win32' | 'darwin' | 'linux', packaged: app.isPackaged }),
    checkForUpdates: () => updater.check(),
    runUpdateCheck: () => updateFlow.run('manual'),
    openExternal: openInBrowser,
    pickFolder: async (current) => {
      // A test run answers for itself (TINKER_E2E_PICK_FOLDER) instead of opening a native dialog.
      if (E2E) return process.env.TINKER_E2E_PICK_FOLDER || null
      const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined
      const opts: Electron.OpenDialogOptions = {
        title: 'Choose the default notes folder',
        properties: ['openDirectory', 'createDirectory'],
        ...(current && fs.existsSync(current) ? { defaultPath: current } : {}),
      }
      const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      return r.canceled || !r.filePaths[0] ? null : r.filePaths[0]
    },
    confirmServerChange: async (from, to) => {
      if (E2E) return process.env.TINKER_E2E_SERVER_CHANGE !== 'deny'
      const host = (u: string) => (u ? new URL(u).host : '')
      const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined
      const opts = {
        type: 'warning' as const,
        buttons: ['Connect', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        title: 'Connect to a different server?',
        message: from ? `Switch from ${host(from)} to ${host(to)}?` : `Connect to ${host(to)}?`,
        detail: `Your sign-in and every note you open will go to ${host(to)}.${from ? ' You will be signed out of the current server.' : ''} Continue only if you asked for this.`,
      }
      const { response } = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
      return response === 0
    },
    savePdf: async (req) => {
      // A test run names the file itself (TINKER_E2E_SAVE_PDF) instead of answering a native dialog.
      let target: string | null
      if (E2E) target = process.env.TINKER_E2E_SAVE_PDF || null
      else {
        const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined
        const opts: Electron.SaveDialogOptions = {
          title: 'Export to PDF',
          defaultPath: path.join(app.getPath('documents'), safePdfName(req.fileName)),
          filters: [{ name: 'PDF', extensions: ['pdf'] }],
        }
        const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
        target = r.canceled || !r.filePath ? null : r.filePath
      }
      if (!target) return false
      const bytes = req.bytes ?? (await renderPdf(req.html!, PDF_FOOTER_TEMPLATE))
      await fs.promises.writeFile(target, bytes)
      return true
    },
    onSettingsChanged: ({ serverUrl }) => {
      if (!serverUrl) return // the default server address and notes folder only matter at the next Connect / start
      // A different server means different accounts: nothing from the old one carries over.
      creds.clearAll()
      auth.reload()
      mainWindow?.loadURL(`${APP_ORIGIN}/editor`)
    },
  })

  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      buildMenuTemplate({
        isMac: process.platform === 'darwin',
        devTools: !app.isPackaged,
        command: (id) => {
          if (id === 'open-folder') void localCtl.pickFolder()
          else if (id === 'open-file') void localCtl.pickFile()
          else if (id === 'add-folder') void localCtl.pickFolderToAdd()
          // Everything else (the Terminal menu) is handled by the page.
          else mainWindow?.webContents.send(Channels.evMenuCommand, id)
        },
        checkForUpdates: () => void updateFlow.run('manual'),
        connectToServer: () => void localCtl.close(),
        openExternal: (u) => void openInBrowser(u),
      }),
    ),
  )

  mainWindow = createWindow(stateFile, logger)
  // A quiet check a little after start: it speaks up only when there is a newer version (never in a test run).
  if (!E2E) setTimeout(() => void updateFlow.run('auto'), 15_000)
  ensureWindow = () => {
    if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createWindow(stateFile, logger)
  }
  // A signed-in launch checks the server's capabilities once and says so if it is too old (never blocks).
  void auth.checkCompat()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow(stateFile, logger)
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}

const withHeaders = withSecurityHeaders

function readBounds(file: string): Bounds | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Bounds
  } catch {
    return null
  }
}

function createWindow(stateFile: string, logger: Logger): BrowserWindow {
  const b = sanitizeBounds(readBounds(stateFile), screen.getAllDisplays().map((d) => d.bounds))
  const win = new BrowserWindow({
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    minWidth: 640,
    minHeight: 420,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#141119' : '#f3f1f8',
    title: 'Tinker Note',
    icon: appIcon,
    webPreferences: { ...WEB_PREFERENCES, preload: path.join(__dirname, '../preload/index.js') },
  })
  if (b.maximized) win.maximize()
  win.once('ready-to-show', () => win.show())

  const save = () => {
    if (win.isDestroyed()) return
    const maximized = win.isMaximized()
    const r = maximized ? (readBounds(stateFile) ?? win.getBounds()) : win.getBounds()
    try {
      fs.writeFileSync(stateFile, JSON.stringify({ ...r, maximized }))
    } catch (e) {
      logger.warn(`window state not saved: ${(e as Error).message}`)
    }
  }
  win.on('resize', save)
  win.on('move', save)
  win.on('close', save)

  // Navigation lock: only the app's own origin loads in a window; https links go to the system browser.
  win.webContents.on('will-navigate', (event, url) => {
    const d = decideNavigation(url)
    if (d.action === 'allow') return
    event.preventDefault()
    if (d.action === 'external') void openInBrowser(d.url)
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    const d = decideNavigation(url)
    if (d.action === 'external') void openInBrowser(d.url)
    return { action: 'deny' }
  })
  win.webContents.on('will-attach-webview', (e) => e.preventDefault())
  // A release has no DevTools (the menu entry is gone; this closes one opened by any other route).
  if (app.isPackaged) win.webContents.on('devtools-opened', () => win.webContents.closeDevTools())
  // A real navigation (reload, switching location) drops the page's terminal tabs: end their shells too.
  win.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) terminals?.killAll()
  })
  win.on('closed', () => terminals?.killAll())
  // The page asks to keep unsaved edits (beforeunload): closing the window or switching location must not drop them silently.
  win.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(win, { type: 'warning', buttons: ['Leave', 'Stay'], defaultId: 1, cancelId: 1, title: 'Unsaved changes', message: 'You have unsaved changes.', detail: 'Leave without saving them?' })
    if (choice === 0) event.preventDefault() // preventDefault means "go ahead and unload"
  })
  win.webContents.on('render-process-gone', (_e, details) => logger.error(`renderer gone: ${details.reason}`))

  void win.loadURL(`${APP_ORIGIN}/editor`)
  return win
}

const MEDIA_EXT = /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico|mp3|wav|ogg|m4a|flac|mp4|webm|mov|pdf)$/i
/** A file under the open local folder that a note may display, or null. Granted real paths only. */
function localMediaFile(local: LocalSession, urlPath: string): string | null {
  let root = local.root
  if (!root || !MEDIA_EXT.test(urlPath)) return null
  const folders = local.info.workspace?.folders ?? []
  if (folders.length > 1) {
    // Several folders: the first segment names the folder (`/Notes/img.png`).
    const [, first = '', ...rest] = urlPath.split('/')
    let label: string
    try {
      label = decodeURIComponent(first)
    } catch {
      return null
    }
    const folder = folders.find((f) => f.label === label)
    if (!folder) return null
    root = folder.path
    urlPath = `/${rest.join('/')}`
  }
  const file = resolveAppFile(root, urlPath)
  if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) return null
  return local.allows(file) ? file : null
}
