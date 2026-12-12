import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { AppInfoSchema, Channels, OpenExternalSchema, SettingsPatchSchema, isTrustedSender, type AppInfo } from '../shared/ipc'
import type { SettingsStore } from './settingsStore'
import type { Logger } from './logger'
import type { UpdateStatus } from './updater'

export interface IpcDeps {
  settings: SettingsStore
  logger: Logger
  appInfo: () => AppInfo
  checkForUpdates: () => Promise<UpdateStatus>
  /** The interactive check (dialogs), as the Help menu runs it. */
  runUpdateCheck: () => Promise<void>
  /** Opens an https URL in the system browser (or, under test, records it). */
  openExternal: (url: string) => Promise<void>
  /** Shows the system folder picker, starting at `current`; the chosen folder or `null` if cancelled. */
  pickFolder: (current: string) => Promise<string | null>
  /** Called after settings changed (the proxy re-reads the server URL, the renderer reloads). */
  onSettingsChanged: (changed: { serverUrl: boolean }) => void
}

/** Every handler checks the sending frame first, then validates its argument. */
function guarded<A, R>(parse: (raw: unknown) => A, fn: (arg: A) => R | Promise<R>) {
  return async (event: IpcMainInvokeEvent, raw?: unknown): Promise<R> => {
    if (!isTrustedSender(event.senderFrame?.url)) throw new Error('Untrusted sender')
    return fn(parse(raw))
  }
}

export function registerIpc(d: IpcDeps): void {
  ipcMain.handle(Channels.appInfo, guarded(() => undefined, () => AppInfoSchema.parse(d.appInfo())))
  ipcMain.handle(Channels.settingsGet, guarded(() => undefined, () => d.settings.get()))
  ipcMain.handle(
    Channels.settingsSet,
    guarded((raw) => SettingsPatchSchema.parse(raw), (patch) => {
      const before = d.settings.get()
      const next = d.settings.set(patch)
      d.logger.info('settings changed')
      d.onSettingsChanged({ serverUrl: next.serverUrl !== before.serverUrl })
      return next
    }),
  )
  ipcMain.handle(
    Channels.pickNotesFolder,
    guarded((raw) => (typeof raw === 'string' ? raw.slice(0, 4096) : ''), (current) => d.pickFolder(current)),
  )
  ipcMain.handle(
    Channels.openExternal,
    guarded((raw) => OpenExternalSchema.parse(raw), async ({ url }) => {
      await d.openExternal(url)
    }),
  )
  ipcMain.handle(Channels.checkForUpdates, guarded(() => undefined, () => d.checkForUpdates()))
  ipcMain.handle(Channels.runUpdateCheck, guarded(() => undefined, () => d.runUpdateCheck()))
}
