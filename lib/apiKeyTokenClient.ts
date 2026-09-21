import { fromBase64Url, toBase64Url, utf8ToBytes, bytesToUtf8, type Bytes } from './crypto/primitives'

/**
 * Browser-side augmentation of a server-issued `tnk_…` token: adds the
 * X25519 private key needed to decrypt a vault (bumping the packed
 * payload to version 2).
 *
 * Deliberately a separate file from `lib/apiKeyToken.ts` (which does the
 * server-side v1 encoding) rather than an addition to it — that file imports
 * `node:crypto` for PEM/seed handling, and this one has to run in the
 * browser, where `Settings → API Keys` calls it right after
 * `POST /api/keys` returns. The server can never do this repacking itself:
 * the X25519 keypair is generated client-side specifically so its private
 * half never crosses the network unwrapped (the wrap-to-VK step reuses
 * `lib/crypto/keyring.ts#trustThisDeviceWithPassword`, the same device-wrap
 * machinery Phase 3 built for browsers).
 *
 * `TOKEN_PREFIX` is redeclared here rather than imported from
 * `lib/apiKeyToken.ts`, purely to avoid pulling that file's `node:crypto`
 * import into a client bundle for the sake of one string constant.
 */
const TOKEN_PREFIX = 'tnk_'

interface TokenPayloadV1 {
  v: number
  u: string
  e: string
  k: string
  s: string
}

interface TokenPayloadV2 extends TokenPayloadV1 {
  v: 2
  /** base64url X25519 private key (32 raw bytes) — decrypts the vault. */
  x: string
}

export function repackTinkerTokenWithX25519(token: string, x25519PrivateKey: Bytes): string {
  if (!token.startsWith(TOKEN_PREFIX)) throw new Error('not a tnk_ token')
  const json = bytesToUtf8(fromBase64Url(token.slice(TOKEN_PREFIX.length)))
  const payload = JSON.parse(json) as TokenPayloadV1
  const next: TokenPayloadV2 = { ...payload, v: 2, x: toBase64Url(x25519PrivateKey) }
  return TOKEN_PREFIX + toBase64Url(utf8ToBytes(JSON.stringify(next)))
}
