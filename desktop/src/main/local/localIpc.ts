import { statSync } from 'node:fs'
import path from 'node:path'
import { clipboard, dialog, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import { Channels } from '../../shared/channels'
import { APP_ORIGIN } from '../../shared/ipc'
import { LocalCallSchema, isTrustedSender, type LocalCall, type LocalCallResult } from '../../shared/ipc'
import type { Logger } from '../logger'
import { isOpenableFile } from './openArgs'
import type { LocalSession, LocalState } from './session'
import { watchLocation } from './watcher'
import { chooseStartFolders, ensureStartFolder } from './startFolder'
import { openSystemTerminal } from './systemTerminal'

export interface LocalIpcDeps {
  session: LocalSession
  logger: Logger
  window: () => BrowserWindow | null
  /** Folder used when nothing else was asked for (created with a Welcome note on first use). */
  defaultDir?: string
  /** A folder the user chose (setting, flag or env): always used at startup instead of the last-used one. */
  pinnedDir?: string
}

function guarded<A, R>(parse: (raw: unknown) => A, fn: (arg: A) => R | Promise<R>) {
  return async (event: IpcMainInvokeEvent, raw?: unknown): Promise<R> => {
    if (!isTrustedSender(event.senderFrame?.url)) throw new Error('Untrusted sender')
    return fn(parse(raw))
  }
}

async function run(session: LocalSession, call: LocalCall): Promise<LocalCallResult> {
  const l = session.fs
  if (!l) return { ok: false, code: 'no-workspace', error: 'No local folder or file is open' }
  switch (call.op) {
    case 'tree': return l.tree()
    case 'manifest': return l.manifest()
    case 'read': return l.read(call.path)
    case 'create': return l.create(call.path, call.content)
    case 'update': return l.update(call.path, call.content, call.mtime)
    case 'remove': return l.remove(call.path)
    case 'rename': return l.rename(call.oldPath, call.newPath)
    case 'mkdir': return l.mkdir(call.path)
    case 'rmdir': return l.rmdir(call.path)
    case 'copy': return l.copy(call.items, call.destFolder)
    case 'orderGet': return { ok: true, data: { ordering: l.ordering() } }
    case 'orderSet': {
      const cur = l.ordering()
      for (const f of call.folders) cur[f.folderPath] = f.order
      l.setOrdering(cur)
      return { ok: true, data: { ok: true } }
    }
    case 'pin': {
      const cur = l.ordering()
      const pinned = new Set(cur.__pinned__ ?? [])
      if (call.pinned) pinned.add(call.path)
      else pinned.delete(call.path)
      l.setOrdering({ ...cur, __pinned__: [...pinned] })
      return { ok: true, data: { ok: true } }
    }
  }
}

/**
 * Opens/closes the local location. Used by the IPC handlers, the File menu and
 * the OS "open with" path (argv, second instance, `open-file`).
 *
 * Switching is two-phase so unsaved work can veto it: the window first
 * navigates to a blank page (which runs the page's `beforeunload` guard and,
 * through `will-prevent-unload`, asks the user); only if that succeeds does the
 * session change and the editor reload onto the new location. A user who
 * chooses "Stay" therefore keeps both their editor and the matching grants.
 */
export function createLocalController(d: LocalIpcDeps) {
  let stopWatch: (() => void) | null = null

  const restartWatch = () => {
    stopWatch?.()
    stopWatch = null
    const ws = d.session.info.workspace
    if (!ws) return
    const send = (changed: string[]) => d.window()?.webContents.send(Channels.evLocalChanged, changed)
    if (ws.kind !== 'workspace') {
      stopWatch = watchLocation(ws.root, ws.file, send)
      return
    }
    // Several folders: one watcher each, reporting tree paths (prefixed with the folder's label).
    const stops = (ws.folders ?? []).map((f) => watchLocation(f.path, undefined, (changed) => send(changed.map((c) => (c ? `${f.label}/${c}` : f.label)))))
    stopWatch = () => stops.forEach((s) => s())
  }

  async function switchTo(apply: () => void): Promise<LocalState> {
    const win = d.window()
    if (win && !win.isDestroyed()) {
      try {
        await win.loadURL(`${APP_ORIGIN}/__blank`)
      } catch {
        return d.session.info // the user chose to stay
      }
    }
    apply()
    restartWatch()
    if (win && !win.isDestroyed()) await win.loadURL(`${APP_ORIGIN}/editor`)
    return d.session.info
  }

  function openMany(paths: string[]): () => void {
    if (paths.length === 1) return open(paths[0])
    return () => void d.session.openFolders(paths)
  }

  function open(p: string): () => void {
    const real = path.resolve(p)
    const stat = statSync(real)
    return () => {
      if (stat.isDirectory()) d.session.openFolder(real)
      else if (isOpenableFile(real)) d.session.openFile(real)
      else throw new Error('Not an openable file')
    }
  }

  return {
    async openPath(p: string): Promise<LocalState> {
      try {
        const apply = open(p)
        const state = await switchTo(() => {
          apply()
          d.logger.info('opened local location') // never the path itself
        })
        return state
      } catch (e) {
        d.logger.warn(`open failed: ${(e as Error).message}`)
        return d.session.info
      }
    },
    /** Several folders as one workspace (a recent workspace). */
    async openFolders(paths: string[]): Promise<LocalState> {
      try {
        const apply = openMany(paths)
        return await switchTo(() => {
          apply()
          d.logger.info('opened local workspace')
        })
      } catch (e) {
        d.logger.warn(`open failed: ${(e as Error).message}`)
        return d.session.info
      }
    },
    /** Adds a folder to the open workspace (or makes one from the open folder). */
    async addFolder(dir: string): Promise<LocalState> {
      const ws = d.session.info.workspace
      if (!ws || ws.kind === 'file') return this.openPath(dir)
      return this.openFolders([...d.session.folderPaths, path.resolve(dir)])
    },
    async removeFolder(real: string): Promise<LocalState> {
      const rest = d.session.folderPaths.filter((p) => p !== real)
      if (rest.length === 0 || rest.length === d.session.folderPaths.length) return d.session.info
      return this.openFolders(rest)
    },
    async pickFolderToAdd() {
      const r = await dialog.showOpenDialog(d.window() ?? undefined!, { title: 'Add Folder to Workspace', properties: ['openDirectory', 'createDirectory'] })
      return r.canceled || !r.filePaths[0] ? d.session.info : this.addFolder(r.filePaths[0])
    },
    /** Cold start: no window yet, so just set the session. */
    openAtStart(p: string | string[]): void {
      try {
        openMany(Array.isArray(p) ? p : [p])()
        restartWatch()
      } catch (e) {
        d.logger.warn(`open failed: ${(e as Error).message}`)
      }
    },
    close: () => switchTo(() => d.session.close()),
    /** What to open when nothing was asked for: the folder or workspace last used, else the default notes folder. */
    startFolder(): string[] | null {
      if (!d.defaultDir) return null
      const dirs = d.pinnedDir ? [d.pinnedDir] : chooseStartFolders(d.session.recents.list(), d.defaultDir)
      if (dirs.length === 1 && (dirs[0] === d.defaultDir || dirs[0] === d.pinnedDir)) {
        try {
          ensureStartFolder(dirs[0])
        } catch (e) {
          d.logger.warn(`default notes folder unavailable: ${(e as Error).message}`)
          return null
        }
      }
      return dirs
    },
    async openDefault(): Promise<LocalState> {
      const dirs = this.startFolder()
      return dirs ? this.openFolders(dirs) : d.session.info
    },
    async pickFolder() {
      const r = await dialog.showOpenDialog(d.window() ?? undefined!, { properties: ['openDirectory'] })
      return r.canceled || !r.filePaths[0] ? d.session.info : this.openPath(r.filePaths[0])
    },
    async pickFile() {
      const r = await dialog.showOpenDialog(d.window() ?? undefined!, {
        properties: ['openFile'],
        filters: [{ name: 'Notes', extensions: ['md', 'markdown', 'mdown', 'txt', 'html', 'htm'] }, { name: 'All files', extensions: ['*'] }],
      })
      return r.canceled || !r.filePaths[0] ? d.session.info : this.openPath(r.filePaths[0])
    },
    dispose: () => stopWatch?.(),
  }
}

export function registerLocalIpc(d: LocalIpcDeps, ctl: ReturnType<typeof createLocalController>): void {
  ipcMain.handle(Channels.localCall, guarded((raw) => LocalCallSchema.parse(raw), (call) => run(d.session, call)))
  ipcMain.handle(Channels.localState, guarded(() => undefined, () => d.session.info))
  ipcMain.handle(Channels.localOpenFolder, guarded(() => undefined, () => ctl.pickFolder()))
  ipcMain.handle(Channels.localOpenFile, guarded(() => undefined, () => ctl.pickFile()))
  ipcMain.handle(Channels.localRecents, guarded(() => undefined, () => d.session.recents.list()))
  ipcMain.handle(Channels.localClearRecents, guarded(() => undefined, () => d.session.recents.clear()))
  ipcMain.handle(
    Channels.localOpenRecent,
    guarded((raw) => z.number().int().min(0).max(100).parse(raw), (index) => {
      const item = d.session.recents.list()[index]
      if (!item) return d.session.info
      return item.kind === 'workspace' && item.folders ? ctl.openFolders(item.folders) : ctl.openPath(item.path)
    }),
  )
  ipcMain.handle(Channels.localOpenDefault, guarded(() => undefined, () => ctl.openDefault()))
  ipcMain.handle(Channels.localClose, guarded(() => undefined, () => ctl.close()))
  const relPath = (raw: unknown) => z.string().max(4096).parse(raw)
  ipcMain.handle(
    Channels.localReveal,
    guarded(relPath, (rel) => {
      const abs = d.session.absolutePath(rel)
      if (abs) shell.showItemInFolder(abs)
    }),
  )
  ipcMain.handle(
    Channels.localCopyPath,
    guarded(relPath, (rel) => {
      const abs = d.session.absolutePath(rel)
      if (abs) clipboard.writeText(abs)
      return !!abs
    }),
  )
  ipcMain.handle(
    Channels.localOpenSystemTerminal,
    guarded(relPath, async (rel) => {
      const abs = d.session.absolutePath(rel)
      if (!abs) return false
      const dir = statSync(abs).isDirectory() ? abs : path.dirname(abs)
      return openSystemTerminal(dir, d.logger)
    }),
  )
  ipcMain.handle(Channels.localAddFolder, guarded(() => undefined, () => ctl.pickFolderToAdd()))
  ipcMain.handle(
    Channels.localRemoveFolder,
    guarded((raw) => z.string().max(4096).parse(raw), (label) => {
      const f = d.session.info.workspace?.folders?.find((x) => x.label === label)
      return f ? ctl.removeFolder(f.path) : d.session.info
    }),
  )
}
