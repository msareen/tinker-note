import { contextBridge, ipcRenderer } from 'electron'
import { Channels } from '../shared/channels'
import type { TinkerDesktopApi } from '../shared/ipc'

/**
 * The only API the renderer sees. Each method is one validated IPC channel;
 * nothing from Node or Electron itself is exposed.
 */
/** Wraps ipcRenderer.on so the renderer never sees the IPC event object (and can unsubscribe). */
function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: unknown, payload: T) => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: TinkerDesktopApi = {
  getAppInfo: () => ipcRenderer.invoke(Channels.appInfo),
  getSettings: () => ipcRenderer.invoke(Channels.settingsGet),
  setSettings: (patch) => ipcRenderer.invoke(Channels.settingsSet, patch),
  openExternal: (url) => ipcRenderer.invoke(Channels.openExternal, { url }),
  checkForUpdates: () => ipcRenderer.invoke(Channels.checkForUpdates),
  auth: {
    getState: () => ipcRenderer.invoke(Channels.authState),
    login: () => ipcRenderer.invoke(Channels.authLogin),
    cancel: () => ipcRenderer.invoke(Channels.authCancel),
    logout: () => ipcRenderer.invoke(Channels.authLogout),
    onCode: (cb) => subscribe(Channels.evAuthCode, cb),
  },
  local: {
    call: (call) => ipcRenderer.invoke(Channels.localCall, call),
    getState: () => ipcRenderer.invoke(Channels.localState),
    openFolder: () => ipcRenderer.invoke(Channels.localOpenFolder),
    openFile: () => ipcRenderer.invoke(Channels.localOpenFile),
    openRecent: (index) => ipcRenderer.invoke(Channels.localOpenRecent, index),
    recents: () => ipcRenderer.invoke(Channels.localRecents),
    clearRecents: () => ipcRenderer.invoke(Channels.localClearRecents),
    close: () => ipcRenderer.invoke(Channels.localClose),
    openDefault: () => ipcRenderer.invoke(Channels.localOpenDefault),
    reveal: (p) => ipcRenderer.invoke(Channels.localReveal, p),
    onChanged: (cb) => subscribe(Channels.evLocalChanged, cb),
    onStateChanged: (cb) => subscribe(Channels.evLocalState, cb),
  },
  onMenuCommand: (cb) => subscribe(Channels.evMenuCommand, cb),
}

contextBridge.exposeInMainWorld('tinkerDesktop', api)
