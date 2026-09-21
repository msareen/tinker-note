import { describe, expect, test } from 'bun:test'
import { decodePairingCode, encodePairingCode } from './devicePairing'
import { randomBytes } from './primitives'

describe('encodePairingCode / decodePairingCode', () => {
  test('round-trips a deviceId and public key', () => {
    const offer = { deviceId: crypto.randomUUID(), publicKey: randomBytes(32) }
    const decoded = decodePairingCode(encodePairingCode(offer))
    expect(decoded.deviceId).toBe(offer.deviceId)
    expect(decoded.publicKey).toEqual(offer.publicKey)
  })

  test('throws on a code with no colon', () => {
    expect(() => decodePairingCode('not-a-valid-code')).toThrow()
  })

  test('throws when the public key portion is not 32 bytes', () => {
    const shortKey = Buffer.from([1, 2, 3]).toString('base64url')
    expect(() => decodePairingCode(`${crypto.randomUUID()}:${shortKey}`)).toThrow()
  })

  test('throws on an empty deviceId', () => {
    const offer = { deviceId: crypto.randomUUID(), publicKey: randomBytes(32) }
    const encoded = encodePairingCode(offer)
    expect(() => decodePairingCode(`:${encoded.split(':')[1]}`)).toThrow()
  })

  test('tolerates surrounding whitespace (a user pasting from a QR/label)', () => {
    const offer = { deviceId: crypto.randomUUID(), publicKey: randomBytes(32) }
    const decoded = decodePairingCode(`  ${encodePairingCode(offer)}  \n`)
    expect(decoded.deviceId).toBe(offer.deviceId)
    expect(decoded.publicKey).toEqual(offer.publicKey)
  })
})
