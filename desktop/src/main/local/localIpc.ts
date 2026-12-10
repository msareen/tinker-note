import { statSync } from 'node:fs'
import path from 'node:path'
import { dialog, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import { Channels } from '../../shared/channels'
import { APP_ORIGIN } from '../../shared/ipc'
import { LocalCallSchema, isTrustedSender, type LocalCall, type LocalCallResult } from '../../shared/ipc'
import type { Logger } from '../logger'
import { isOpenableFile } from './openArgs'
import type { LocalSession, LocalState } from './session'
import { watchLocation } from './watcher'
import { chooseStartFolder, ensureStartFolder } from './startFolder'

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
    case 'orderGet': return { ok: true, data: { ordering: l.tree().ok ? (l.tree() as { data: { ordering: unknown } }).data.ordering : {} } }
    case 'orderSet': {
      const cur = (l.tree() as { ok: true; data: { ordering: Record<string, string[]> } }).data.ordering
      for (const f of call.folders) cur[f.folderPath] = f.order
      l.setOrdering(cur)
      return { ok: true, data: { ok: true } }
    }
    case 'pin': {
      const cur = (l.tree() as { ok: true; data: { ordering: Record<string, string[]> } }).data.ordering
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
    if (ws) stopWatch = watchLocation(ws.root, ws.file, (changed) => d.window()?.webContents.send(Channels.evLocalChanged, changed))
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
    /** Cold start: no window yet, so just set the session. */
    openAtStart(p: string): void {
      try {
        open(p)()
        restartWatch()
      } catch (e) {
        d.logger.warn(`open failed: ${(e as Error).message}`)
      }
    },
    close: () => switchTo(() => d.session.close()),
    /** The folder to open when nothing was asked for: the last one used, else the default notes folder. */
    startFolder(): string | null {
      if (!d.defaultDir) return null
      const dir = d.pinnedDir ?? chooseStartFolder(d.session.recents.list(), d.defaultDir)
      if (dir === d.defaultDir || dir === d.pinnedDir) {
        try {
          ensureStartFolder(dir)
        } catch (e) {
          d.logger.warn(`default notes folder unavailable: ${(e as Error).message}`)
          return null
        }
      }
      return dir
    },
    async openDefault(): Promise<LocalState> {
      const dir = this.startFolder()
      return dir ? this.openPath(dir) : d.session.info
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
      return item ? ctl.openPath(item.path) : d.session.info
    }),
  )
  ipcMain.handle(Channels.localOpenDefault, guarded(() => undefined, () => ctl.openDefault()))
  ipcMain.handle(Channels.localClose, guarded(() => undefined, () => ctl.close()))
  ipcMain.handle(
    Channels.localReveal,
    guarded((raw) => z.string().max(4096).parse(raw), (rel) => {
      const root = d.session.root
      if (!root) return
      const abs = path.join(root, ...rel.split('/'))
      if (d.session.allows(abs)) shell.showItemInFolder(abs)
    }),
  )
}
