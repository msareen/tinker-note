import { describe, expect, test } from 'bun:test'
import crypto from 'node:crypto'
import {
  generateCliKeys,
  verificationCode,
  normalizeServerUrl,
  buildAuthUrl,
  startLoopback,
} from './login'
import {
  parseCliAuthRequest,
  verificationInput,
  formatVerificationCode,
  callbackUrl,
  callbackDeniedUrl,
  encodeCompletionCode,
  decodeCompletionCode,
} from '../connected-lib/src/cliAuth'
import { encodeTinkerToken, decodeTinkerToken } from '../connected-lib/src/api'
import { decryptEnvelope } from '../connected-lib/src/crypto'
import { publicKeyPemFromRaw } from '../lib/apiKeyToken'
import * as keyring from '../lib/crypto/keyring'
import type { VaultFile } from '../types/api'

function request(keys = generateCliKeys()) {
  return {
    pub: keys.edPub.toString('base64url'),
    xpub: keys.xPub.toString('base64url'),
    state: crypto.randomBytes(24).toString('base64url'),
    host: 'test-host',
  }
}

describe('verification code', () => {
  test('formats 40 bits as XXXX-XXXX in Crockford base32', () => {
    expect(formatVerificationCode(new Uint8Array(32))).toBe('0000-0000')
    expect(formatVerificationCode(new Uint8Array(32).fill(0xff))).toBe('ZZZZ-ZZZZ')
    expect(verificationCode(request())).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/)
  })

  test('the CLI (node:crypto) and the page (WebCrypto) compute the same code', async () => {
    const req = request()
    const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(verificationInput(req)))
    expect(formatVerificationCode(new Uint8Array(digest))).toBe(verificationCode(req))
  })

  test('a different key gives a different code', () => {
    const req = request()
    const other = { ...req, xpub: generateCliKeys().xPub.toString('base64url') }
    expect(verificationCode(other)).not.toBe(verificationCode(req))
  })
})

describe('parseCliAuthRequest', () => {
  test('accepts the URL the CLI builds, with and without a port', () => {
    const req = request()
    for (const port of [undefined, 51234]) {
      const url = new URL(buildAuthUrl('https://tinkernote.in', { ...req, port }))
      expect(url.pathname).toBe('/cli-auth')
      expect(parseCliAuthRequest(url.searchParams)).toEqual({ ...req, port })
    }
  })

  test('rejects bad keys, short state, missing host and bad ports', () => {
    const good = request()
    const bad = [
      { ...good, pub: 'abc' },
      { ...good, xpub: good.xpub + 'AA' },
      { ...good, state: 'short' },
      { ...good, host: '' },
    ]
    for (const b of bad) expect(typeof parseCliAuthRequest(new URLSearchParams(b))).toBe('string')
    for (const port of ['80', '70000', 'x']) {
      expect(typeof parseCliAuthRequest(new URLSearchParams({ ...good, port }))).toBe('string')
    }
  })
})

describe('completion code', () => {
  test('round-trips and carries no key material', () => {
    const result = { state: 'st', keyId: 'kid', email: 'a@b.c', vault: true }
    const code = encodeCompletionCode(result)
    expect(code.startsWith('tnkc_')).toBe(true)
    expect(decodeCompletionCode(code)).toEqual(result)
    expect(decodeCompletionCode('tnk_abc')).toBeNull()
    expect(decodeCompletionCode('tnkc_!!!')).toBeNull()
  })
})

describe('normalizeServerUrl', () => {
  test('defaults to https, http for localhost, strips trailing slash', () => {
    expect(normalizeServerUrl('tinkernote.in')).toBe('https://tinkernote.in')
    expect(normalizeServerUrl('localhost:3000')).toBe('http://localhost:3000')
    expect(normalizeServerUrl('http://localhost:3000/')).toBe('http://localhost:3000')
    expect(normalizeServerUrl('https://example.com/notes/')).toBe('https://example.com/notes')
  })
})

describe('CLI-generated keys', () => {
  test('the token the CLI packs signs requests the server verifies with the registered public key', () => {
    const keys = generateCliKeys()
    const token = encodeTinkerToken({ apiUrl: 'https://x.test/', email: 'a@b.c', keyId: 'kid', seed: keys.seed })
    const cfg = decodeTinkerToken(token)
    expect(cfg).toMatchObject({ apiUrl: 'https://x.test', email: 'a@b.c', keyId: 'kid' })
    expect(cfg.x25519PrivateKey).toBeUndefined()

    // What POST /api/keys stores for publicKey: keys.edPub.
    const pem = publicKeyPemFromRaw(keys.edPub.toString('base64url'))!
    const msg = Buffer.from('assertion')
    const sig = crypto.sign(null, msg, cfg.privateKey)
    expect(crypto.verify(null, msg, pem, sig)).toBe(true)
  })

  test('publicKeyPemFromRaw rejects anything that is not a raw Ed25519 key', () => {
    expect(publicKeyPemFromRaw('abc')).toBeNull()
    expect(publicKeyPemFromRaw(123)).toBeNull()
    expect(publicKeyPemFromRaw(crypto.randomBytes(33).toString('base64url'))).toBeNull()
  })

  test('a vault wrap made by the browser to the CLI X25519 key decrypts notes in the CLI', async () => {
    const password = 'correct horse battery staple'
    const { vault } = await keyring.createVault(password)
    const fullVault = { ...vault, rev: 1 } as VaultFile
    const envelope = await keyring.encryptNote('secret from the browser', 'a.md')

    const keys = generateCliKeys()
    // What /cli-auth does with the xpub from the link.
    const wrap = await keyring.trustThisDeviceWithPassword(password, fullVault, new Uint8Array(keys.xPub) as never)

    const token = encodeTinkerToken({
      apiUrl: 'https://x.test',
      email: 'a@b.c',
      keyId: 'kid',
      seed: keys.seed,
      x25519PrivateKey: keys.xPriv,
    })
    const cfg = decodeTinkerToken(token)
    expect(decryptEnvelope(envelope, cfg.x25519PrivateKey!, wrap)).toBe('secret from the browser')
    keyring.lock()
  })
})

describe('loopback callback', () => {
  test('ignores a wrong state, then resolves with the page result', async () => {
    const state = crypto.randomBytes(24).toString('base64url')
    const loop = await startLoopback(state)
    try {
      const wrong = await fetch(callbackUrl(loop.port, { state: 'nope', keyId: 'k', email: 'e', vault: false }))
      expect(wrong.status).toBe(400)

      const ok = await fetch(callbackUrl(loop.port, { state, keyId: 'kid', email: 'a@b.c', vault: true }))
      expect(ok.status).toBe(200)
      expect(await loop.result).toEqual({ state, keyId: 'kid', email: 'a@b.c', vault: true })
    } finally {
      loop.close()
    }
  })

  test('a cancel from the page rejects', async () => {
    const state = crypto.randomBytes(24).toString('base64url')
    const loop = await startLoopback(state)
    try {
      await fetch(callbackDeniedUrl(loop.port, state))
      await expect(loop.result).rejects.toThrow('cancelled')
    } finally {
      loop.close()
    }
  })
})
