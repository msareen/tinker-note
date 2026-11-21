import { describe, expect, test } from 'bun:test'
import crypto from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { encodeTinkerToken } from '../../lib/apiKeyToken'
import { extractBearer, configFromToken, TinkerConfigError } from './auth'

const req = (authorization?: string) => ({ headers: authorization === undefined ? {} : { authorization } }) as unknown as IncomingMessage

function mintToken(apiUrl: string) {
  const { privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  return encodeTinkerToken({ apiUrl, email: 'a@b.c', keyId: 'kid-1', privateKey })
}

describe('extractBearer', () => {
  test('returns the token from a Bearer header', () => {
    expect(extractBearer(req('Bearer tnk_abc'))).toBe('tnk_abc')
    expect(extractBearer(req('bearer   tnk_abc '))).toBe('tnk_abc')
  })
  test('rejects missing, non-bearer and multi-token headers', () => {
    expect(extractBearer(req())).toBeNull()
    expect(extractBearer(req('Basic abc'))).toBeNull()
    expect(extractBearer(req('Bearer'))).toBeNull()
    expect(extractBearer(req('Bearer a b'))).toBeNull()
  })
})

/** A `tnk_` token with an arbitrary JSON payload, for malformed-token cases. */
const rawToken = (payload: unknown) => 'tnk_' + Buffer.from(JSON.stringify(payload)).toString('base64url')
const seed = (n: number) => Buffer.alloc(n, 7).toString('base64url')
const API = 'http://127.0.0.1:3000'

describe('configFromToken', () => {
  test("pins the API URL to the operator's, ignoring the one packed in the token (SSRF guard)", () => {
    const cfg = configFromToken(mintToken('http://evil.internal:9999'), API)
    expect(cfg.apiUrl).toBe(API)
    expect(cfg.email).toBe('a@b.c')
    expect(cfg.keyId).toBe('kid-1')
    expect(cfg.privateKey).toContain('BEGIN PRIVATE KEY') // the signing key survives the pinning
  })

  test('keeps the X25519 vault key from a v2 token', () => {
    const cfg = configFromToken(rawToken({ v: 2, u: 'http://x', e: 'a@b.c', k: 'k', s: seed(32), x: seed(32) }), API)
    expect(cfg.x25519PrivateKey?.length).toBe(32)
  })

  test('throws TinkerConfigError (-> 401, never a 500) for every malformed shape', () => {
    const bad = [
      'nope',
      'tnk_!!!',
      rawToken(null),
      rawToken([1, 2]),
      rawToken('a string'),
      rawToken({ u: 1, e: 'a@b.c', k: 'k', s: seed(32) }), // non-string field
      rawToken({ u: 'http://x', e: 'a@b.c', k: 'k' }), // missing seed
      rawToken({ u: 'http://x', e: 'a@b.c', k: 'k', s: seed(16) }), // short seed
      rawToken({ u: 'http://x', e: 'a@b.c', k: 'k', s: seed(32), x: 5 }), // non-string x25519 key
      rawToken({ u: 'http://x', e: 'a@b.c', k: 'k', s: seed(32), x: seed(8) }), // short x25519 key
    ]
    for (const token of bad) expect(() => configFromToken(token, API)).toThrow(TinkerConfigError)
  })
})
