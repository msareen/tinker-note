import crypto from 'crypto'

/**
 * Single-string packaging for CLI credentials.
 *
 * The CLI needs four things to talk to a vault: the server URL, the owning
 * email, the key id (sent as the JWT `kid`), and the Ed25519 private key.
 * Rather than make the user paste four env vars, we pack them into one
 * opaque token:
 *
 *   tnk_<base64url(JSON.stringify({ v, u, e, k, s }))>
 *
 * `s` is the raw 32-byte Ed25519 *seed* (base64url), not the PEM — a PKCS#8
 * PEM is ~120 characters of mostly fixed ASN.1 prefix, and the seed alone is
 * enough to reconstruct it. Nothing here is encrypted: the token IS the
 * secret, exactly as the PEM was.
 */

export const TOKEN_PREFIX = 'tnk_'
const TOKEN_VERSION = 1

interface TokenPayload {
  v: number
  u: string // apiUrl
  e: string // email
  k: string // keyId
  s: string // base64url Ed25519 seed (32 bytes)
  /**
   * Unix seconds after which the key stops working. Informational for clients:
   * the server enforces `ApiKeyRecord.expiresAt` regardless. It lets the remote
   * MCP service answer an expired OAuth access token with an HTTP 401 (which
   * is what makes an OAuth client refresh) instead of a tool error.
   */
  exp?: number
}

function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** Extracts the raw 32-byte seed from a PKCS#8 Ed25519 private key PEM. */
function seedFromPem(pem: string): Buffer {
  const der = crypto
    .createPrivateKey(pem)
    .export({ type: 'pkcs8', format: 'der' }) as Buffer
  // PKCS#8 Ed25519 is a fixed 48 bytes: a 16-byte ASN.1 prefix + the seed.
  if (der.length !== 48) throw new Error('Unexpected Ed25519 PKCS#8 length')
  return der.subarray(16)
}

/**
 * Packs credentials into the single `tnk_…` token handed to the user once at
 * key-generation time.
 */
export function encodeTinkerToken(input: {
  apiUrl: string
  email: string
  keyId: string
  privateKey: string // PKCS#8 PEM
  /** Epoch milliseconds the key expires at, if it does (see `TokenPayload.exp`). */
  expiresAtMs?: number
}): string {
  const payload: TokenPayload = {
    v: TOKEN_VERSION,
    u: input.apiUrl.replace(/\/+$/, ''),
    e: input.email,
    k: input.keyId,
    s: base64url(seedFromPem(input.privateKey)),
    ...(input.expiresAtMs ? { exp: Math.floor(input.expiresAtMs / 1000) } : {}),
  }
  return TOKEN_PREFIX + base64url(Buffer.from(JSON.stringify(payload), 'utf-8'))
}

/** SPKI DER prefix for a raw 32-byte Ed25519 public key (RFC 8410). */
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')

/**
 * Turns a client-supplied base64url raw Ed25519 public key (the CLI's browser
 * login, via `POST /api/keys` `publicKey`) into the SPKI PEM the key store
 * holds. Returns null if it isn't a usable Ed25519 public key.
 */
export function publicKeyPemFromRaw(raw: unknown): string | null {
  if (typeof raw !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(raw)) return null
  const bytes = Buffer.from(raw, 'base64url')
  if (bytes.length !== 32) return null
  try {
    return crypto
      .createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, bytes]), format: 'der', type: 'spki' })
      .export({ type: 'spki', format: 'pem' })
      .toString()
  } catch {
    return null
  }
}
