import crypto from 'node:crypto'
import os from 'node:os'
import { encodeTinkerToken } from '../../../connected-lib/src/api'
import { buildAuthUrl, generateCliKeys, probeServer, startLoopback, verificationCode } from '../../../cli/login'

export interface LoginHooks {
  /** Opens the system browser. */
  openExternal: (url: string) => Promise<void>
  /** Called with the code the page must show, so the app can display it next to "waiting…". */
  onCode: (code: string) => void
}

export interface LoginHandle {
  result: Promise<{ token: string; email: string; keyId: string; vault: boolean }>
  cancel: () => void
}

const TIMEOUT_MS = 10 * 60 * 1000

/**
 * The CLI's browser login (`cli/login.ts`, protocol in `connected-lib/src/cliAuth.ts`), run by the
 * main process: it generates its own Ed25519 and X25519 key pairs, the signed-in browser authorises
 * their public halves, and the page redirects to a loopback port with nothing secret in it. The
 * private keys never leave this process (and never cross IPC); no password is typed into the app.
 * The X25519 key is kept only so the token matches the CLI's v2 format; the desktop unlocks an
 * encrypted vault with the Vault Password in the renderer, as the browser does.
 */
export async function startBrowserLogin(server: string, hooks: LoginHooks): Promise<LoginHandle> {
  await probeServer(server)
  const keys = generateCliKeys()
  const state = crypto.randomBytes(24).toString('base64url')
  const base = { pub: keys.edPub.toString('base64url'), xpub: keys.xPub.toString('base64url'), state, host: (os.hostname() || 'this computer').slice(0, 100) }
  const loop = await startLoopback(state)
  hooks.onCode(verificationCode(base))
  await hooks.openExternal(buildAuthUrl(server, { ...base, port: loop.port }))

  let timer: ReturnType<typeof setTimeout> | undefined
  let rejectCancel: (e: Error) => void = () => {}
  const guard = new Promise<never>((_, reject) => {
    rejectCancel = reject
    timer = setTimeout(() => reject(new Error('Timed out waiting for the browser (10 minutes).')), TIMEOUT_MS)
  })
  const result = Promise.race([loop.result, guard])
    .then((r) => ({
      token: encodeTinkerToken({ apiUrl: server, email: r.email, keyId: r.keyId, seed: keys.seed, x25519PrivateKey: r.vault ? keys.xPriv : undefined }),
      email: r.email,
      keyId: r.keyId,
      vault: r.vault,
    }))
    .finally(() => {
      clearTimeout(timer)
      loop.close()
    })
  return { result, cancel: () => rejectCancel(new Error('Sign-in cancelled')) }
}
