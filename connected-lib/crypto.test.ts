import { describe, expect, test } from 'bun:test'
import crypto from 'node:crypto'
import {
  b64u,
  decodeEnvelopeId,
  decryptEnvelope,
  encryptEnvelope,
  fromB64u,
  isEnvelope,
  CliCryptoError,
  type DeviceWrap,
} from './src/crypto'

// Cross-implementation tests against the app's own browser-side crypto,
// proving the two independent implementations (WebCrypto here via Bun,
// node:crypto in connected-lib/src/crypto.ts) agree on the wire format byte-for-byte —
// not just that each one is internally consistent.
import * as primitives from '../lib/crypto/primitives'
import * as records from '../lib/crypto/records'
import { decodeEnvelope as appDecodeEnvelope } from '../lib/crypto/envelope'

/** Builds a device wrap the way lib/crypto/keyring.ts#wrapVaultKeyForDevice does, for a given VK. */
async function makeDeviceWrap(vk: primitives.Bytes): Promise<{ devicePrivateKey: Buffer; wrap: DeviceWrap }> {
  const device = primitives.generateX25519KeyPair()
  const ephemeral = primitives.generateX25519KeyPair()
  const sharedSecret = primitives.x25519SharedSecret(ephemeral.secretKey, device.publicKey)
  const wrapKey = await primitives.hkdfSha256(sharedSecret, 'tnk.v1.device')
  const iv = primitives.randomBytes(12)
  const ct = await primitives.aesGcmEncrypt(wrapKey, iv, vk)
  return {
    devicePrivateKey: Buffer.from(device.secretKey),
    wrap: { epk: primitives.toBase64Url(ephemeral.publicKey), iv: primitives.toBase64Url(iv), ct: primitives.toBase64Url(ct) },
  }
}

describe('base64url round-trip', () => {
  test('encodes and decodes arbitrary bytes', () => {
    const original = crypto.randomBytes(37)
    expect(fromB64u(b64u(original)).equals(original)).toBe(true)
  })
})

describe('isEnvelope', () => {
  test('detects a well-formed envelope header', () => {
    expect(isEnvelope('---\ntnk: 1\nid: x\n---\nAAAA')).toBe(true)
  })
  test('rejects plaintext frontmatter', () => {
    expect(isEnvelope('---\ndate: 2024-01-01\n---\n\nHello')).toBe(false)
  })
  test('rejects plain markdown', () => {
    expect(isEnvelope('# Hello')).toBe(false)
  })
})

describe('encryptEnvelope / decryptEnvelope round-trip (CLI-only)', () => {
  test('round-trips content using the CLI-side implementation alone', async () => {
    const vk = crypto.randomBytes(32)
    const { devicePrivateKey, wrap } = await makeDeviceWrap(vk as unknown as primitives.Bytes)
    const id = crypto.randomUUID()
    const envelope = encryptEnvelope('hello from the CLI', devicePrivateKey, wrap, id, 1)
    expect(isEnvelope(envelope)).toBe(true)
    expect(decryptEnvelope(envelope, devicePrivateKey, wrap)).toBe('hello from the CLI')
    expect(decodeEnvelopeId(envelope)).toBe(id)
  })

  test('round-trips empty, multi-byte, and CRLF content', async () => {
    const vk = crypto.randomBytes(32)
    const { devicePrivateKey, wrap } = await makeDeviceWrap(vk as unknown as primitives.Bytes)
    for (const plaintext of ['', 'emoji 🔒 日本語', 'line1\r\nline2\r\n']) {
      const envelope = encryptEnvelope(plaintext, devicePrivateKey, wrap, crypto.randomUUID(), 1)
      expect(decryptEnvelope(envelope, devicePrivateKey, wrap)).toBe(plaintext)
    }
  })

  test('throws under the wrong device key', async () => {
    const vkA = crypto.randomBytes(32)
    const { devicePrivateKey, wrap } = await makeDeviceWrap(vkA as unknown as primitives.Bytes)
    const envelope = encryptEnvelope('secret', devicePrivateKey, wrap, crypto.randomUUID(), 1)

    // A second, unrelated device wrap (different VK entirely) must not unwrap this envelope.
    const vkB = crypto.randomBytes(32)
    const { devicePrivateKey: otherDeviceKey, wrap: otherWrap } = await makeDeviceWrap(
      vkB as unknown as primitives.Bytes,
    )
    expect(() => decryptEnvelope(envelope, otherDeviceKey, otherWrap)).toThrow(CliCryptoError)
  })

  test('throws on tampered ciphertext', async () => {
    const vk = crypto.randomBytes(32)
    const { devicePrivateKey, wrap } = await makeDeviceWrap(vk as unknown as primitives.Bytes)
    const envelope = encryptEnvelope('a reasonably long secret message here', devicePrivateKey, wrap, crypto.randomUUID(), 1)
    const lines = envelope.split('\n')
    const lastIdx = lines.length - 1 - [...lines].reverse().findIndex((l) => l.trim().length > 0)
    lines[lastIdx] = (lines[lastIdx][0] === 'A' ? 'B' : 'A') + lines[lastIdx].slice(1)
    expect(() => decryptEnvelope(lines.join('\n'), devicePrivateKey, wrap)).toThrow(CliCryptoError)
  })

  test('throws on a header field tampered (AAD mismatch)', async () => {
    const vk = crypto.randomBytes(32)
    const { devicePrivateKey, wrap } = await makeDeviceWrap(vk as unknown as primitives.Bytes)
    const envelope = encryptEnvelope('secret', devicePrivateKey, wrap, crypto.randomUUID(), 1)
    const tampered = envelope.replace(/gen: 1/, 'gen: 2')
    expect(tampered).not.toBe(envelope)
    expect(() => decryptEnvelope(tampered, devicePrivateKey, wrap)).toThrow(CliCryptoError)
  })

  test('throws on a malformed (non-envelope) input', () => {
    const devicePrivateKey = crypto.randomBytes(32)
    const wrap: DeviceWrap = { epk: 'AAAA', iv: 'AAAA', ct: 'AAAA' }
    expect(() => decryptEnvelope('not an envelope', devicePrivateKey, wrap)).toThrow(CliCryptoError)
  })
})

describe('cross-implementation interop with the app\'s browser-side crypto', () => {
  test('the app encrypts (WebCrypto), the CLI decrypts (node:crypto)', async () => {
    const vk = primitives.randomBytes(32)
    const { devicePrivateKey, wrap } = await makeDeviceWrap(vk)
    const vkWrap = await primitives.hkdfSha256(vk, 'tnk.v1.wrap')
    const id = crypto.randomUUID()

    const envelope = await records.encryptNote('encrypted by the browser side', vkWrap, { id, gen: 1 })
    const decrypted = decryptEnvelope(envelope, devicePrivateKey, wrap)
    expect(decrypted).toBe('encrypted by the browser side')
  })

  test('the CLI encrypts (node:crypto), the app decrypts (WebCrypto)', async () => {
    const vk = primitives.randomBytes(32)
    const { devicePrivateKey, wrap } = await makeDeviceWrap(vk)
    const vkWrap = await primitives.hkdfSha256(vk, 'tnk.v1.wrap')
    const id = crypto.randomUUID()

    const envelope = encryptEnvelope('encrypted by the CLI', devicePrivateKey, wrap, id, 1)
    const decrypted = await records.decryptNote(envelope, vkWrap)
    expect(decrypted).toBe('encrypted by the CLI')
  })

  test('both sides parse the same envelope header identically', async () => {
    const vk = primitives.randomBytes(32)
    const vkWrap = await primitives.hkdfSha256(vk, 'tnk.v1.wrap')
    const envelope = await records.encryptNote('shared parsing test', vkWrap, { id: crypto.randomUUID(), gen: 7 })

    const appHeader = appDecodeEnvelope(envelope).header
    const cliId = decodeEnvelopeId(envelope)
    expect(cliId).toBe(appHeader.id)
  })

  test('a device wrap created by the app (simulated) unwraps correctly in the CLI', async () => {
    // Simulates lib/crypto/keyring.ts#wrapVaultKeyForDevice exactly (same
    // primitives, same call shape) to prove the CLI's unwrap chain agrees.
    const vk = primitives.randomBytes(32)
    const device = primitives.generateX25519KeyPair()
    const ephemeral = primitives.generateX25519KeyPair()
    const sharedSecret = primitives.x25519SharedSecret(ephemeral.secretKey, device.publicKey)
    const wrapKey = await primitives.hkdfSha256(sharedSecret, 'tnk.v1.device')
    const iv = primitives.randomBytes(12)
    const ct = await primitives.aesGcmEncrypt(wrapKey, iv, vk)
    const wrap: DeviceWrap = {
      epk: primitives.toBase64Url(ephemeral.publicKey),
      iv: primitives.toBase64Url(iv),
      ct: primitives.toBase64Url(ct),
    }
    const devicePrivateKey = Buffer.from(device.secretKey)

    const vkWrap = await primitives.hkdfSha256(vk, 'tnk.v1.wrap')
    const envelope = await records.encryptNote('device-wrapped end to end', vkWrap, { id: crypto.randomUUID(), gen: 1 })
    expect(decryptEnvelope(envelope, devicePrivateKey, wrap)).toBe('device-wrapped end to end')
  })
})
