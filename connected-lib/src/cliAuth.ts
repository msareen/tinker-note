/**
 * Browser login for the CLI (`tinkernote auth`): the request format and the
 * verification code, shared by the CLI (Node) and the `/cli-auth` page
 * (browser). Pure: no `node:` imports and no WebCrypto. Each side hashes
 * {@link verificationInput} with its own SHA-256 and formats the digest with
 * {@link formatVerificationCode}, so the two can't drift.
 *
 * The flow, end to end:
 * 1. The CLI generates an Ed25519 signing key pair and an X25519 key pair
 *    locally. The private halves never leave the machine.
 * 2. It opens `<server>/cli-auth?…` with the two public keys, a random
 *    `state`, its hostname, and (loopback mode) a `127.0.0.1` port.
 * 3. The signed-in user checks that the page shows the same verification
 *    code as the terminal, re-enters the Vault Password for an encrypted
 *    vault, and authorizes. The page registers the public signing key
 *    (`POST /api/keys` with `publicKey`) and wraps the Vault Key to the
 *    X25519 public key in the browser (`PUT /api/vault`).
 * 4. The page hands back only non-secret values (key id, email, whether the
 *    vault is encrypted): by redirecting to the loopback callback, or as a
 *    completion code the user pastes into the CLI.
 * 5. The CLI checks `state`, packs its own `tnk_` token and writes its config.
 *
 * The verification code exists because the link carries public keys: anyone
 * could send the user a link with *their* keys in it, and approving it would
 * hand them vault access. The code is a hash of exactly those keys and the
 * state, so a link that didn't come from the user's own terminal shows a
 * different code.
 */

/** Query parameter names on `/cli-auth`, and the loopback callback path. */
export const CLI_AUTH = {
  path: '/cli-auth',
  probePath: '/api/cli-auth',
  callbackPath: '/callback',
  version: 1,
} as const

/** Prefix of the completion code shown by the page in manual (no-loopback) mode. */
export const COMPLETION_PREFIX = 'tnkc_'

export interface CliAuthRequest {
  /** base64url raw 32-byte Ed25519 public key. */
  pub: string
  /** base64url raw 32-byte X25519 public key. */
  xpub: string
  /** base64url random value, at least 16 bytes. */
  state: string
  /** The CLI machine's hostname, shown on the page and used as the default key label. */
  host: string
  /** Loopback callback port; absent in manual mode. */
  port?: number
}

/** What the page hands back to the CLI. None of it is secret. */
export interface CliAuthResult {
  state: string
  keyId: string
  email: string
  /** True when the account has an encrypted vault and the X25519 key was wrapped. */
  vault: boolean
}

const B64URL_RE = /^[A-Za-z0-9_-]+$/

function base64urlLength(s: string): number {
  // Unpadded base64url: 4 chars per 3 bytes.
  return Math.floor((s.length * 3) / 4)
}

/** Validates the page's query parameters. Returns an error message, or the parsed request. */
export function parseCliAuthRequest(params: { get(name: string): string | null }): CliAuthRequest | string {
  const pub = params.get('pub') ?? ''
  const xpub = params.get('xpub') ?? ''
  const state = params.get('state') ?? ''
  const host = (params.get('host') ?? '').trim()
  const portRaw = params.get('port')

  if (!B64URL_RE.test(pub) || base64urlLength(pub) !== 32) return 'The link is missing a valid signing key.'
  if (!B64URL_RE.test(xpub) || base64urlLength(xpub) !== 32) return 'The link is missing a valid encryption key.'
  if (!B64URL_RE.test(state) || base64urlLength(state) < 16) return 'The link is missing a valid state value.'
  if (!host || host.length > 100) return 'The link is missing the computer name.'

  let port: number | undefined
  if (portRaw !== null) {
    port = Number(portRaw)
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return 'The link has an invalid port.'
  }
  return { pub, xpub, state, host, port }
}

/** The exact bytes (as a string) both sides hash for the verification code. */
export function verificationInput(req: Pick<CliAuthRequest, 'pub' | 'xpub' | 'state'>): string {
  return `tinkernote-cli-auth-v1\n${req.pub}\n${req.xpub}\n${req.state}`
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/**
 * Formats a SHA-256 digest as `XXXX-XXXX`: its first 40 bits in Crockford
 * base32 (no I, L, O or U, so it reads aloud cleanly).
 */
export function formatVerificationCode(digest: Uint8Array): string {
  // 40 bits fit exactly in a double, so plain arithmetic is safe here.
  let bits = 0
  for (let i = 0; i < 5; i++) bits = bits * 256 + digest[i]
  let out = ''
  for (let i = 7; i >= 0; i--) out += CROCKFORD[Math.floor(bits / 2 ** (i * 5)) % 32]
  return `${out.slice(0, 4)}-${out.slice(4)}`
}

/** Builds the loopback callback URL the page redirects to. */
export function callbackUrl(port: number, result: CliAuthResult): string {
  const q = new URLSearchParams({
    state: result.state,
    keyId: result.keyId,
    email: result.email,
    vault: result.vault ? '1' : '0',
  })
  return `http://127.0.0.1:${port}${CLI_AUTH.callbackPath}?${q.toString()}`
}

/** Builds the loopback callback URL for a cancelled request. */
export function callbackDeniedUrl(port: number, state: string): string {
  const q = new URLSearchParams({ state, error: 'denied' })
  return `http://127.0.0.1:${port}${CLI_AUTH.callbackPath}?${q.toString()}`
}

function toB64url(s: string): string {
  const b64 =
    typeof btoa === 'function'
      ? btoa(unescape(encodeURIComponent(s)))
      : Buffer.from(s, 'utf-8').toString('base64')
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromB64url(s: string): string {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/')
  return typeof atob === 'function'
    ? decodeURIComponent(escape(atob(b64)))
    : Buffer.from(b64, 'base64').toString('utf-8')
}

/** Encodes the result as the completion code shown in manual mode. */
export function encodeCompletionCode(result: CliAuthResult): string {
  return COMPLETION_PREFIX + toB64url(JSON.stringify({ s: result.state, k: result.keyId, e: result.email, v: result.vault ? 1 : 0 }))
}

/** Decodes a pasted completion code, or returns null if it isn't one. */
export function decodeCompletionCode(code: string): CliAuthResult | null {
  const trimmed = code.trim()
  if (!trimmed.startsWith(COMPLETION_PREFIX)) return null
  try {
    const p = JSON.parse(fromB64url(trimmed.slice(COMPLETION_PREFIX.length))) as Record<string, unknown>
    if (typeof p.s !== 'string' || typeof p.k !== 'string' || typeof p.e !== 'string') return null
    return { state: p.s, keyId: p.k, email: p.e, vault: p.v === 1 }
  } catch {
    return null
  }
}
