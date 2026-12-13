import crypto from 'node:crypto'
import { decodeTinkerToken } from '../../../connected-lib/src/api'

export interface Credential {
  email: string
  keyId: string
  /** A fresh 120-second assertion for the `Authorization` header. */
  assertion(): string
}

const b64 = (v: Buffer | string) => Buffer.from(v).toString('base64url')

/**
 * Builds a credential from a `tnk_…` token. The Ed25519 private key stays
 * inside this closure in the main process; the renderer only ever receives the
 * result of a request, never anything that could sign one.
 */
export function credentialFromToken(token: string): Credential {
  const cfg = decodeTinkerToken(token)
  const key = crypto.createPrivateKey(cfg.privateKey)
  return {
    email: cfg.email,
    keyId: cfg.keyId,
    assertion() {
      const now = Math.floor(Date.now() / 1000)
      const input = `${b64(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', kid: cfg.keyId }))}.${b64(JSON.stringify({ sub: cfg.email, iat: now, exp: now + 120, aud: 'tinkernote', jti: crypto.randomUUID() }))}`
      return `${input}.${b64(crypto.sign(null, Buffer.from(input), key))}`
    },
  }
}
