import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { startBrowserLogin, type LoginHandle } from './auth'
import { credentialFromToken, type Credential } from './bearer'
import { checkServerCompat, describeCompat } from './compat'
import type { CredentialStore } from './credentials'
import type { Logger } from './logger'
import type { SettingsStore } from './settingsStore'
import { Channels } from '../shared/channels'
import { isTrustedSender, type AuthLoginResult, type AuthStateInfo } from '../shared/ipc'

export interface AuthDeps {
  settings: SettingsStore
  creds: CredentialStore
  logger: Logger
  window: () => BrowserWindow | null
  openExternal: (url: string) => Promise<void>
  fetch: typeof fetch
  /** Tells the user something non-blocking (a native message box). */
  notify: (message: string) => void
}

/** The signed-in API credential (browser flow) and the IPC around signing in and out. */
export function createAuth(d: AuthDeps) {
  let current: Credential | null = null

  const load = () => {
    current = null
    const server = d.settings.get().serverUrl
    const token = server ? d.creds.token(server) : null
    if (!token) return
    try {
      current = credentialFromToken(token)
    } catch {
      d.creds.clearToken() // a corrupt stored credential is dropped, never half-used
    }
  }
  load()

  const state = (): AuthStateInfo => ({ credential: current ? { email: current.email } : null, serverUrl: d.settings.get().serverUrl, keychain: d.creds.persistent })

  /** Revokes the key on the server (as `tinkernote logout` does), then forgets it. False = server unreachable, nothing removed. */
  async function signOut(): Promise<boolean> {
    const cred = current
    if (!cred) return true
    const server = d.settings.get().serverUrl
    try {
      const res = await d.fetch(`${server}/api/keys?id=${encodeURIComponent(cred.keyId)}`, { method: 'DELETE', headers: { authorization: `Bearer ${cred.assertion()}` } })
      // 401/404: the key is already gone server-side; forget it locally too.
      if (!res.ok && res.status !== 401 && res.status !== 404) return false
    } catch {
      return false
    }
    d.creds.clearToken()
    current = null
    d.logger.info('signed out (key revoked)')
    return true
  }

  /** Once per server version: say what an older server will not support. Never blocks anything. */
  const warned = new Set<string>()
  async function checkCompat() {
    const server = d.settings.get().serverUrl
    if (!server || !current) return null
    const c = await checkServerCompat(d.fetch, server, current)
    const msg = describeCompat(c)
    const key = `${server}@${c.version ?? '?'}`
    if (msg && !warned.has(key)) {
      warned.add(key)
      d.logger.warn(`server lacks: ${c.missing.map((m) => m.feature).join(', ')}`)
      d.notify(msg)
    }
    return c
  }

  let pending: LoginHandle | null = null

  function register() {
    const guard = <A, R>(fn: (arg: A) => R | Promise<R>) => async (event: IpcMainInvokeEvent, raw?: A): Promise<R> => {
      if (!isTrustedSender(event.senderFrame?.url)) throw new Error('Untrusted sender')
      return fn(raw as A)
    }
    ipcMain.handle(Channels.authState, guard(() => state()))
    ipcMain.handle(
      Channels.authLogin,
      guard(async (): Promise<AuthLoginResult> => {
        const server = d.settings.get().serverUrl
        if (!server) return { ok: false, error: 'Enter a server URL first' }
        pending?.cancel()
        try {
          pending = await startBrowserLogin(server, { openExternal: d.openExternal, onCode: (code) => d.window()?.webContents.send(Channels.evAuthCode, code) })
          const r = await pending.result
          d.creds.setToken(server, r.token)
          load()
          d.logger.info('signed in with the browser flow')
          void checkCompat()
          return { ok: true, email: r.email, vault: r.vault }
        } catch (e) {
          return { ok: false, error: (e as Error).message }
        } finally {
          pending = null
        }
      }),
    )
    ipcMain.handle(Channels.authCancel, guard(() => void pending?.cancel()))
    ipcMain.handle(
      Channels.authLogout,
      guard(async () => ((await signOut()) ? { ok: true } : { ok: false, error: 'Could not reach the server to revoke this key. Nothing was removed; try again when online.' })),
    )
  }

  return { register, credential: () => current, signOut, reload: load, checkCompat }
}
