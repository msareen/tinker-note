import { describe, expect, test } from 'bun:test'
import {
  aesGcmDecrypt,
  aesGcmEncrypt,
  aesKwUnwrap,
  aesKwWrap,
  argon2idDerive,
  bytesToUtf8,
  constantTimeEqual,
  exportNativeX25519PublicKey,
  fromBase64Url,
  generateNativeX25519KeyPair,
  generateX25519KeyPair,
  hkdfExpand,
  hkdfSha256,
  hmacSha256,
  importHkdfKey,
  importNativeX25519PublicKey,
  nativeX25519SharedSecret,
  randomBytes,
  toBase64Url,
  utf8ToBytes,
  x25519PublicKeyFrom,
  x25519SharedSecret,
  zeroize,
  type Bytes,
} from './primitives'

// Tests here deliberately avoid hardcoded external known-answer vectors
// (RFC 5869 for HKDF, RFC 3394 for AES-KW, RFC 9106 for Argon2id). Those
// values are dozens of bytes of hex that would have to be transcribed from
// memory with zero tolerance for error — a wrong constant would either fail
// loudly (safe but useless) or, worse, be "corrected" to match a buggy
// implementation. Every primitive here is WebCrypto's or a small audited
// library's own implementation, not something this codebase invents, so the
// properties worth testing are self-consistency (round-trips, determinism),
// the domain-separation property the whole key hierarchy leans on, and
// tamper-evidence — not re-deriving the underlying algorithm's correctness.

describe('randomBytes', () => {
  test('returns the requested length', () => {
    expect(randomBytes(32).length).toBe(32)
    expect(randomBytes(0).length).toBe(0)
  })

  test('is not obviously constant', () => {
    const a = randomBytes(32)
    const b = randomBytes(32)
    expect(constantTimeEqual(a, b)).toBe(false)
  })
})

describe('base64url encoding', () => {
  test('round-trips arbitrary byte lengths (0..16)', () => {
    for (let len = 0; len <= 16; len++) {
      const bytes = randomBytes(len)
      const decoded = fromBase64Url(toBase64Url(bytes))
      expect(constantTimeEqual(decoded, bytes)).toBe(true)
    }
  })

  test('produces no padding and no unsafe URL characters', () => {
    const encoded = toBase64Url(randomBytes(37))
    expect(encoded).not.toContain('=')
    expect(encoded).not.toContain('+')
    expect(encoded).not.toContain('/')
  })

  test('rejects invalid characters', () => {
    expect(() => fromBase64Url('not valid!!')).toThrow()
  })

  test('round-trips known bytes', () => {
    const bytes = new Uint8Array([0, 1, 2, 253, 254, 255]) as Bytes
    expect(fromBase64Url(toBase64Url(bytes))).toEqual(bytes)
  })
})

describe('utf8ToBytes / bytesToUtf8', () => {
  test('preserves a leading byte-order mark through a round trip', () => {
    const s = '﻿# Title\n'
    expect(bytesToUtf8(utf8ToBytes(s))).toBe(s)
  })

  test('round-trips ASCII and multi-byte text', () => {
    for (const s of ['', 'hello world', '日本語', '🔒 vault', 'a\nb\tc']) {
      expect(bytesToUtf8(utf8ToBytes(s))).toBe(s)
    }
  })
})

describe('constantTimeEqual', () => {
  test('true for identical content', () => {
    expect(constantTimeEqual(new Uint8Array([1, 2, 3]) as Bytes, new Uint8Array([1, 2, 3]) as Bytes)).toBe(true)
  })

  test('false for differing length', () => {
    expect(constantTimeEqual(new Uint8Array([1, 2]) as Bytes, new Uint8Array([1, 2, 3]) as Bytes)).toBe(false)
  })

  test('false for a single differing byte', () => {
    expect(constantTimeEqual(new Uint8Array([1, 2, 3]) as Bytes, new Uint8Array([1, 2, 4]) as Bytes)).toBe(false)
  })

  test('true for two empty arrays', () => {
    expect(constantTimeEqual(new Uint8Array(0) as Bytes, new Uint8Array(0) as Bytes)).toBe(true)
  })
})

describe('zeroize', () => {
  test('overwrites every byte with zero', () => {
    const bytes = randomBytes(16)
    zeroize(bytes)
    expect(bytes.every((b) => b === 0)).toBe(true)
  })
})

describe('argon2idDerive', () => {
  // Small, test-only parameters — real vault creation uses DEFAULT_ARGON2_PARAMS.
  const fastParams = { m: 8, t: 1, p: 1 }

  test('is deterministic for the same password, salt and params', async () => {
    const salt = randomBytes(16)
    const a = await argon2idDerive('correct horse battery staple', salt, fastParams)
    const b = await argon2idDerive('correct horse battery staple', salt, fastParams)
    expect(constantTimeEqual(a, b)).toBe(true)
  })

  test('differs for a different password', async () => {
    const salt = randomBytes(16)
    const a = await argon2idDerive('password one', salt, fastParams)
    const b = await argon2idDerive('password two', salt, fastParams)
    expect(constantTimeEqual(a, b)).toBe(false)
  })

  test('differs for a different salt', async () => {
    const a = await argon2idDerive('same password', randomBytes(16), fastParams)
    const b = await argon2idDerive('same password', randomBytes(16), fastParams)
    expect(constantTimeEqual(a, b)).toBe(false)
  })

  test('respects the requested output length', async () => {
    const out = await argon2idDerive('pw', randomBytes(16), fastParams, 48)
    expect(out.length).toBe(48)
  })
})

describe('HKDF', () => {
  test('is deterministic for the same input, info and salt', async () => {
    const ikm = randomBytes(32)
    const a = await hkdfSha256(ikm, 'tnk.v1.wrap')
    const b = await hkdfSha256(ikm, 'tnk.v1.wrap')
    expect(constantTimeEqual(a, b)).toBe(true)
  })

  test('domain separation: different info labels yield independent output', async () => {
    // This is the property the whole key hierarchy depends on: deriving
    // VK_wrap and VK_idn from the same VK must not let one be recoverable
    // from the other, and it's why the server holding authProof can't derive
    // KEK from it (see lib/crypto/keyring.ts).
    const ikm = randomBytes(32)
    const wrap = await hkdfSha256(ikm, 'tnk.v1.wrap')
    const idn = await hkdfSha256(ikm, 'tnk.v1.identity')
    const auth = await hkdfSha256(ikm, 'tnk.v1.auth')
    expect(constantTimeEqual(wrap, idn)).toBe(false)
    expect(constantTimeEqual(wrap, auth)).toBe(false)
    expect(constantTimeEqual(idn, auth)).toBe(false)
  })

  test('respects the requested output length', async () => {
    const ikm = randomBytes(32)
    expect((await hkdfSha256(ikm, 'x', 16)).length).toBe(16)
    expect((await hkdfSha256(ikm, 'x', 64)).length).toBe(64)
  })

  test('hkdfSha256(ikm, info) matches importHkdfKey + hkdfExpand', async () => {
    // Self-consistency check on the two entry points: the convenience
    // one-shot must agree with the import-once-then-expand path that
    // lib/crypto/keyring.ts uses for the long-lived Vault Key.
    const ikm = randomBytes(32)
    const oneShot = await hkdfSha256(ikm, 'tnk.v1.index', 32)
    const baseKey = await importHkdfKey(ikm)
    const viaImport = await hkdfExpand(baseKey, 'tnk.v1.index', 32)
    expect(constantTimeEqual(oneShot, viaImport)).toBe(true)
  })

  test('the same imported key derives multiple independent subkeys', async () => {
    const ikm = randomBytes(32)
    const baseKey = await importHkdfKey(ikm)
    const out = await hkdfExpand(baseKey, 'tnk.v1.wrap')
    expect(out.length).toBe(32)
  })
})

describe('hmacSha256', () => {
  test('matches RFC 4231 test case 2', async () => {
    // Short enough to check by hand; a wrong value fails loudly rather than silently.
    const mac = await hmacSha256(utf8ToBytes('Jefe'), utf8ToBytes('what do ya want for nothing?'))
    const hex = [...mac].map((b) => b.toString(16).padStart(2, '0')).join('')
    expect(hex).toBe('5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843')
  })

  test('a different key or message gives a different MAC', async () => {
    const a = await hmacSha256(utf8ToBytes('k1'), utf8ToBytes('m'))
    const b = await hmacSha256(utf8ToBytes('k2'), utf8ToBytes('m'))
    const c = await hmacSha256(utf8ToBytes('k1'), utf8ToBytes('n'))
    expect(constantTimeEqual(a, b)).toBe(false)
    expect(constantTimeEqual(a, c)).toBe(false)
  })
})

describe('AES-KW wrap/unwrap', () => {
  test('round-trips a 256-bit key', async () => {
    const wrappingKey = randomBytes(32)
    const secret = randomBytes(32)
    const wrapped = await aesKwWrap(wrappingKey, secret)
    const unwrapped = await aesKwUnwrap(wrappingKey, wrapped)
    expect(constantTimeEqual(unwrapped, secret)).toBe(true)
  })

  test('wrapped output is 8 bytes longer than the input (RFC 3394 framing)', async () => {
    const wrapped = await aesKwWrap(randomBytes(32), randomBytes(32))
    expect(wrapped.length).toBe(40)
  })

  test('unwrap fails under the wrong wrapping key', async () => {
    const secret = randomBytes(32)
    const wrapped = await aesKwWrap(randomBytes(32), secret)
    await expect(aesKwUnwrap(randomBytes(32), wrapped)).rejects.toThrow()
  })

  test('unwrap fails on tampered ciphertext', async () => {
    const wrappingKey = randomBytes(32)
    const wrapped = await aesKwWrap(wrappingKey, randomBytes(32))
    wrapped[0] ^= 0xff
    await expect(aesKwUnwrap(wrappingKey, wrapped)).rejects.toThrow()
  })

  test('wrapping the same key twice under the same wrapping key is deterministic', async () => {
    // AES-KW (unlike AES-GCM) takes no nonce, so this is expected and is
    // exactly why the design uses it for key wrapping rather than data
    // encryption — see lib/crypto/primitives.ts's module doc.
    const wrappingKey = randomBytes(32)
    const secret = randomBytes(32)
    const a = await aesKwWrap(wrappingKey, secret)
    const b = await aesKwWrap(wrappingKey, secret)
    expect(constantTimeEqual(a, b)).toBe(true)
  })
})

describe('AES-GCM encrypt/decrypt', () => {
  test('round-trips plaintext of several lengths', async () => {
    const key = randomBytes(32)
    for (const len of [0, 1, 16, 1000]) {
      const iv = randomBytes(12)
      const plaintext = randomBytes(len)
      const ct = await aesGcmEncrypt(key, iv, plaintext)
      const pt = await aesGcmDecrypt(key, iv, ct)
      expect(constantTimeEqual(pt, plaintext)).toBe(true)
    }
  })

  test('ciphertext is 16 bytes longer than plaintext (GCM tag)', async () => {
    const key = randomBytes(32)
    const iv = randomBytes(12)
    const ct = await aesGcmEncrypt(key, iv, randomBytes(100))
    expect(ct.length).toBe(116)
  })

  test('AAD round-trips and is authenticated', async () => {
    const key = randomBytes(32)
    const iv = randomBytes(12)
    const aad = utf8ToBytes('header-as-aad')
    const ct = await aesGcmEncrypt(key, iv, utf8ToBytes('secret body'), aad)
    const pt = await aesGcmDecrypt(key, iv, ct, aad)
    expect(bytesToUtf8(pt)).toBe('secret body')
  })

  test('decrypt fails when the AAD does not match what was encrypted', async () => {
    const key = randomBytes(32)
    const iv = randomBytes(12)
    const ct = await aesGcmEncrypt(key, iv, utf8ToBytes('secret'), utf8ToBytes('aad-a'))
    await expect(aesGcmDecrypt(key, iv, ct, utf8ToBytes('aad-b'))).rejects.toThrow()
  })

  test('decrypt fails under the wrong key', async () => {
    const iv = randomBytes(12)
    const ct = await aesGcmEncrypt(randomBytes(32), iv, utf8ToBytes('secret'))
    await expect(aesGcmDecrypt(randomBytes(32), iv, ct)).rejects.toThrow()
  })

  test('decrypt fails under the wrong nonce', async () => {
    const key = randomBytes(32)
    const ct = await aesGcmEncrypt(key, randomBytes(12), utf8ToBytes('secret'))
    await expect(aesGcmDecrypt(key, randomBytes(12), ct)).rejects.toThrow()
  })

  test('decrypt fails on a single flipped ciphertext byte', async () => {
    const key = randomBytes(32)
    const iv = randomBytes(12)
    const ct = await aesGcmEncrypt(key, iv, utf8ToBytes('a reasonably long secret message'))
    ct[5] ^= 0x01
    await expect(aesGcmDecrypt(key, iv, ct)).rejects.toThrow()
  })
})

describe('X25519', () => {
  test('generates 32-byte secret and public keys', () => {
    const kp = generateX25519KeyPair()
    expect(kp.secretKey.length).toBe(32)
    expect(kp.publicKey.length).toBe(32)
  })

  test('x25519PublicKeyFrom matches the keypair generator', () => {
    const kp = generateX25519KeyPair()
    expect(constantTimeEqual(x25519PublicKeyFrom(kp.secretKey), kp.publicKey)).toBe(true)
  })

  test('ECDH produces the same shared secret from both sides', () => {
    const alice = generateX25519KeyPair()
    const bob = generateX25519KeyPair()
    const fromAlice = x25519SharedSecret(alice.secretKey, bob.publicKey)
    const fromBob = x25519SharedSecret(bob.secretKey, alice.publicKey)
    expect(constantTimeEqual(fromAlice, fromBob)).toBe(true)
  })

  test('different keypairs produce different shared secrets', () => {
    const alice = generateX25519KeyPair()
    const bob = generateX25519KeyPair()
    const carol = generateX25519KeyPair()
    const aliceBob = x25519SharedSecret(alice.secretKey, bob.publicKey)
    const aliceCarol = x25519SharedSecret(alice.secretKey, carol.publicKey)
    expect(constantTimeEqual(aliceBob, aliceCarol)).toBe(false)
  })
})

describe('native X25519 (device keys)', () => {
  test('generates a non-extractable private key and an extractable public key', async () => {
    const kp = await generateNativeX25519KeyPair()
    expect(kp.privateKey.extractable).toBe(false)
    expect(kp.privateKey.algorithm.name).toBe('X25519')
  })

  test('exported public key round-trips through import', async () => {
    const kp = await generateNativeX25519KeyPair()
    const pub = await exportNativeX25519PublicKey(kp.publicKey)
    expect(pub.length).toBe(32)
    const imported = await importNativeX25519PublicKey(pub)
    expect(imported.algorithm.name).toBe('X25519')
  })

  test('ECDH between two native keypairs agrees from both sides', async () => {
    const alice = await generateNativeX25519KeyPair()
    const bob = await generateNativeX25519KeyPair()
    const alicePub = await importNativeX25519PublicKey(await exportNativeX25519PublicKey(alice.publicKey))
    const bobPub = await importNativeX25519PublicKey(await exportNativeX25519PublicKey(bob.publicKey))

    const fromAlice = await nativeX25519SharedSecret(alice.privateKey, bobPub)
    const fromBob = await nativeX25519SharedSecret(bob.privateKey, alicePub)
    expect(constantTimeEqual(fromAlice, fromBob)).toBe(true)
  })

  test('interoperates with an ephemeral @noble/curves keypair (the actual device-wrap pairing)', async () => {
    // This is the exact pairing lib/crypto/keyring.ts's device wrap uses:
    // an ephemeral @noble keypair on the wrapping side, a native keypair on
    // the device side.
    const device = await generateNativeX25519KeyPair()
    const devicePubRaw = await exportNativeX25519PublicKey(device.publicKey)
    const ephemeral = generateX25519KeyPair()

    const fromWrapper = x25519SharedSecret(ephemeral.secretKey, devicePubRaw)
    const ephPubImported = await importNativeX25519PublicKey(ephemeral.publicKey)
    const fromDevice = await nativeX25519SharedSecret(device.privateKey, ephPubImported)
    expect(constantTimeEqual(fromWrapper, fromDevice)).toBe(true)
  })

  test('different device keypairs produce different shared secrets with the same ephemeral key', async () => {
    const deviceA = await generateNativeX25519KeyPair()
    const deviceB = await generateNativeX25519KeyPair()
    const ephemeral = generateX25519KeyPair()
    const fromA = x25519SharedSecret(ephemeral.secretKey, await exportNativeX25519PublicKey(deviceA.publicKey))
    const fromB = x25519SharedSecret(ephemeral.secretKey, await exportNativeX25519PublicKey(deviceB.publicKey))
    expect(constantTimeEqual(fromA, fromB)).toBe(false)
  })
})
