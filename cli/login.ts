/**
 * Browser login for `tinkernote auth`. The CLI generates its own Ed25519 and
 * X25519 key pairs, asks the signed-in browser to authorize their public
 * halves at `<server>/cli-auth`, and then builds its own `tnk_` token. No
 * private key ever leaves this machine. Protocol and verification code:
 * `connected-lib/src/cliAuth.ts`.
 */
import crypto from 'node:crypto'
import http from 'node:http'
import os from 'node:os'
import { spawn } from 'node:child_process'
import {
  CLI_AUTH,
  verificationInput,
  formatVerificationCode,
  decodeCompletionCode,
  type CliAuthRequest,
  type CliAuthResult,
} from '../connected-lib/src/cliAuth.js'
import { encodeTinkerToken } from '../connected-lib/src/api.js'

export const DEFAULT_SERVER = 'https://tinkernote.in'
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000

/** Thrown for any login failure the user should see as a plain message. */
export class LoginError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LoginError'
  }
}

export interface CliKeys {
  /** Raw 32-byte Ed25519 seed (private). */
  seed: Buffer
  /** Raw 32-byte Ed25519 public key. */
  edPub: Buffer
  /** Raw 32-byte X25519 private key. */
  xPriv: Buffer
  /** Raw 32-byte X25519 public key. */
  xPub: Buffer
}

/** Ed25519 and X25519 PKCS#8 and SPKI DER are fixed-size: the raw 32 bytes are the tail. */
function rawTail(der: Buffer): Buffer {
  return Buffer.from(der.subarray(der.length - 32))
}

export function generateCliKeys(): CliKeys {
  const ed = crypto.generateKeyPairSync('ed25519')
  const x = crypto.generateKeyPairSync('x25519')
  return {
    seed: rawTail(ed.privateKey.export({ type: 'pkcs8', format: 'der' })),
    edPub: rawTail(ed.publicKey.export({ type: 'spki', format: 'der' })),
    xPriv: rawTail(x.privateKey.export({ type: 'pkcs8', format: 'der' })),
    xPub: rawTail(x.publicKey.export({ type: 'spki', format: 'der' })),
  }
}

export function verificationCode(req: Pick<CliAuthRequest, 'pub' | 'xpub' | 'state'>): string {
  return formatVerificationCode(crypto.createHash('sha256').update(verificationInput(req), 'utf-8').digest())
}

/** Normalizes `--url`: adds https:// when no scheme is given and strips trailing slashes. */
export function normalizeServerUrl(input: string): string {
  let s = input.trim()
  if (!/^https?:\/\//i.test(s)) s = (/^(localhost|127\.0\.0\.1|\[::1\])(:|$)/i.test(s) ? 'http://' : 'https://') + s
  const u = new URL(s)
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`
}

/** Builds the `/cli-auth` URL the browser opens. */
export function buildAuthUrl(server: string, req: CliAuthRequest): string {
  const q = new URLSearchParams({ pub: req.pub, xpub: req.xpub, state: req.state, host: req.host })
  if (req.port) q.set('port', String(req.port))
  return `${server}${CLI_AUTH.path}?${q.toString()}`
}

/** Checks the server has the `/cli-auth` page, so an older server fails with a clear message. */
export async function probeServer(server: string): Promise<void> {
  let res: Response
  try {
    res = await fetch(`${server}${CLI_AUTH.probePath}`, { signal: AbortSignal.timeout(15_000) })
  } catch (err) {
    throw new LoginError(`Could not reach ${server}: ${err instanceof Error ? err.message : String(err)}`)
  }
  const body = (await res.json().catch(() => null)) as { cliAuth?: number } | null
  if (!res.ok || !body || typeof body.cliAuth !== 'number') {
    throw new LoginError(
      `${server} doesn't support browser login yet (it needs a newer tinker-note app). ` +
        `Run \`tinkernote auth --paste\` and paste a key from Settings → API Keys instead.`
    )
  }
}

/** Opens `url` in the default browser. Resolves false if no opener could be started. */
export function openBrowser(url: string): Promise<boolean> {
  // rundll32 takes the URL as one argument, so `&` in the query isn't
  // interpreted by cmd.exe (which `start` would need).
  const [cmd, args] =
    process.platform === 'win32'
      ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]]
  return new Promise((resolve) => {
    try {
      const child = spawn(cmd, args, { stdio: 'ignore', detached: true })
      child.once('error', () => resolve(false))
      child.once('spawn', () => {
        child.unref()
        resolve(true)
      })
    } catch {
      resolve(false)
    }
  })
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a)
  const bb = Buffer.from(b)
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb)
}

const PAGE = (title: string, body: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
  `<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem">` +
  `<h2>${title}</h2><p>${body}</p></body>`

/**
 * Listens on `127.0.0.1` for the page's redirect. Resolves with the result
 * once a callback carrying the expected `state` arrives; requests with any
 * other state are answered with 400 and ignored.
 */
export function startLoopback(state: string): Promise<{
  port: number
  result: Promise<CliAuthResult>
  close: () => void
}> {
  return new Promise((resolveStart, rejectStart) => {
    let settle: { resolve: (r: CliAuthResult) => void; reject: (e: Error) => void }
    const result = new Promise<CliAuthResult>((resolve, reject) => {
      settle = { resolve, reject }
    })
    result.catch(() => {}) // the caller may stop waiting (e.g. after a pasted code)

    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (req.method !== 'GET' || url.pathname !== CLI_AUTH.callbackPath) {
        res.writeHead(404).end()
        return
      }
      const q = url.searchParams
      if (!safeEqual(q.get('state') ?? '', state)) {
        res.writeHead(400, { 'Content-Type': 'text/html' }).end(PAGE('Login failed', 'This login link has expired. Run <code>tinkernote auth</code> again.'))
        return
      }
      if (q.get('error')) {
        res.writeHead(200, { 'Content-Type': 'text/html' }).end(PAGE('Login cancelled', 'You can close this tab.'))
        settle.reject(new LoginError('Login was cancelled in the browser.'))
        return
      }
      const keyId = q.get('keyId') ?? ''
      const email = q.get('email') ?? ''
      if (!keyId || !email) {
        res.writeHead(400, { 'Content-Type': 'text/html' }).end(PAGE('Login failed', 'The callback was incomplete.'))
        settle.reject(new LoginError('The browser returned an incomplete response.'))
        return
      }
      res
        .writeHead(200, { 'Content-Type': 'text/html' })
        .end(PAGE('tinkernote CLI is signed in', 'You can close this tab and return to your terminal.'))
      settle.resolve({ state, keyId, email, vault: q.get('vault') === '1' })
    })
    server.once('error', rejectStart)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (!addr || typeof addr === 'string') return rejectStart(new LoginError('Could not open a local port'))
      resolveStart({
        port: addr.port,
        result,
        close: () => {
          server.close()
          server.closeAllConnections?.()
        },
      })
    })
  })
}

export interface BrowserLoginOptions {
  server: string
  /** Don't try to open a browser: print the link and ask for the completion code. */
  manual: boolean
  /** Prompts for a line of input; resolves '' at EOF. */
  ask: (question: string) => Promise<string>
  /** Writes progress text for the user. */
  log: (text: string) => void
}

export interface BrowserLoginResult {
  token: string
  email: string
  keyId: string
  vault: boolean
}

/** Runs the whole browser login and returns the packed token (not yet written anywhere). */
export async function browserLogin(opts: BrowserLoginOptions): Promise<BrowserLoginResult> {
  await probeServer(opts.server)

  const keys = generateCliKeys()
  const state = crypto.randomBytes(24).toString('base64url')
  const host = os.hostname().slice(0, 100) || 'this computer'
  const base = { pub: keys.edPub.toString('base64url'), xpub: keys.xPub.toString('base64url'), state, host }
  const code = verificationCode(base)

  let result: CliAuthResult
  if (opts.manual) {
    const url = buildAuthUrl(opts.server, base)
    opts.log(`Open this link in a browser where you're signed in to ${opts.server}:\n\n  ${url}\n\n`)
    opts.log(`Check that the page shows this verification code: ${code}\n\n`)
    result = await readCompletionCode(opts.ask, state)
  } else {
    const loop = await startLoopback(state)
    try {
      const url = buildAuthUrl(opts.server, { ...base, port: loop.port })
      const opened = await openBrowser(url)
      opts.log(
        (opened
          ? `Opened your browser to authorize this CLI. If it didn't open, visit:\n\n  ${url}\n\n`
          : `Open this link in your browser to authorize this CLI:\n\n  ${url}\n\n`) +
          `Check that the page shows this verification code: ${code}\n` +
          `Waiting for the browser… (Ctrl+C to cancel)\n`
      )
      let timer: NodeJS.Timeout | undefined
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new LoginError('Timed out waiting for the browser (10 minutes).')), LOGIN_TIMEOUT_MS)
      })
      try {
        result = await Promise.race([loop.result, timeout])
      } finally {
        clearTimeout(timer)
      }
    } finally {
      loop.close()
    }
  }

  const token = encodeTinkerToken({
    apiUrl: opts.server,
    email: result.email,
    keyId: result.keyId,
    seed: keys.seed,
    x25519PrivateKey: result.vault ? keys.xPriv : undefined,
  })
  return { token, email: result.email, keyId: result.keyId, vault: result.vault }
}

async function readCompletionCode(ask: (q: string) => Promise<string>, state: string): Promise<CliAuthResult> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const line = (await ask('Completion code: ')).trim()
    if (!line) throw new LoginError('No completion code entered.')
    const result = decodeCompletionCode(line)
    if (!result) {
      process.stdout.write('That is not a completion code (it starts with "tnkc_"). Try again.\n')
      continue
    }
    if (!safeEqual(result.state, state)) {
      throw new LoginError('That completion code belongs to a different login attempt. Run `tinkernote auth` again.')
    }
    return result
  }
  throw new LoginError('No valid completion code entered.')
}
