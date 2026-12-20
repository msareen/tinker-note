import type { MenuItemConstructorOptions } from 'electron'

export interface MenuActions {
  /** Sends a command id to the renderer (it maps it to its own shortcut/handler). */
  command: (id: string) => void
  checkForUpdates: () => void
  /** Leave the open local notes and show the server screen. */
  connectToServer: () => void
  openExternal: (url: string) => void
  isMac: boolean
  /**
   * Offer DevTools and force-reload. Development only: in a release they would let anything that can
   * make a user paste into the console reach the terminal and file bridges the page is trusted with.
   */
  devTools: boolean
}

/**
 * The editor's own shortcuts (Ctrl+S, Ctrl+P, …) are handled inside the page,
 * so the menu only carries window/edit/view roles and the few app commands. A
 * menu accelerator that duplicated a page shortcut would fire it twice.
 */
export function buildMenuTemplate(a: MenuActions): MenuItemConstructorOptions[] {
  const mac = a.isMac
  return [
    ...(mac ? [{ role: 'appMenu' } as MenuItemConstructorOptions] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Open Folder…', click: () => a.command('open-folder') },
        { label: 'Open File…', click: () => a.command('open-file') },
        { label: 'Add Folder to Workspace…', click: () => a.command('add-folder') },
        { type: 'separator' },
        // The page owns the shortcut (registerAccelerator: false), so it doesn't fire twice.
        { label: 'Print…', accelerator: 'CmdOrCtrl+Shift+P', registerAccelerator: false, click: () => a.command('print') },
        { label: 'Export to PDF…', click: () => a.command('export-pdf') },
        { type: 'separator' },
        { label: 'Connect to a Server…', click: () => a.connectToServer() },
        { type: 'separator' },
        mac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        ...(a.devTools ? [{ role: 'forceReload' } as MenuItemConstructorOptions] : []),
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(a.devTools ? [{ role: 'toggleDevTools' } as MenuItemConstructorOptions] : []),
      ],
    },
    {
      // Shortcuts as in VS Code. The page handles the keys itself (see the note above), so these are shown, not registered.
      label: 'Terminal',
      submenu: [
        { label: 'New Terminal', accelerator: 'Ctrl+Shift+`', registerAccelerator: false, click: () => a.command('terminal-new') },
        { label: 'Toggle Terminal', accelerator: 'Ctrl+`', registerAccelerator: false, click: () => a.command('terminal-toggle') },
        { type: 'separator' },
        { label: 'Kill Terminal', click: () => a.command('terminal-kill') },
        { label: 'Open in System Terminal', click: () => a.command('terminal-system') },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        { label: 'Check for Updates…', click: () => a.checkForUpdates() },
        { label: 'Project Page', click: () => a.openExternal('https://github.com/msareen/tinker-note') },
      ],
    },
  ]
}
