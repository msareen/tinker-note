import { describe, expect, test } from 'bun:test'
import { randomUUID } from 'crypto'
import {
  AttachmentDecryptError,
  decryptAttachment,
  encryptAttachment,
  PLAINTEXT_CHUNK_SIZE,
  totalChunksFor,
} from './attachments'
import { constantTimeEqual, randomBytes, toBase64Url, type Bytes } from './primitives'

function mediaId() {
  return randomUUID()
}

function meta(enc: { noncePrefix: Bytes; plaintextSize: number }) {
  return { noncePrefix: toBase64Url(enc.noncePrefix), plaintextSize: enc.plaintextSize }
}

describe('totalChunksFor', () => {
  test('0 bytes is 0 chunks', () => expect(totalChunksFor(0)).toBe(0))
  test('exactly one chunk size is 1 chunk', () => expect(totalChunksFor(PLAINTEXT_CHUNK_SIZE)).toBe(1))
  test('one byte over a chunk boundary is 2 chunks', () => expect(totalChunksFor(PLAINTEXT_CHUNK_SIZE + 1)).toBe(2))
  test('one byte under a chunk boundary is still 1 chunk', () => expect(totalChunksFor(PLAINTEXT_CHUNK_SIZE - 1)).toBe(1))
})

describe('encryptAttachment / decryptAttachment round-trip', () => {
  test('round-trips an empty file', async () => {
    const ak = randomBytes(32)
    const id = mediaId()
    const plaintext = new Uint8Array(0) as Bytes
    const enc = await encryptAttachment(plaintext, ak, id)
    expect(enc.ciphertext.length).toBe(0)
    const dec = await decryptAttachment(enc.ciphertext, ak, meta(enc), id)
    expect(dec.length).toBe(0)
  })

  test('round-trips a sub-chunk file', async () => {
    const ak = randomBytes(32)
    const id = mediaId()
    const plaintext = randomBytes(1000)
    const enc = await encryptAttachment(plaintext, ak, id)
    const dec = await decryptAttachment(enc.ciphertext, ak, meta(enc), id)
    expect(constantTimeEqual(dec, plaintext)).toBe(true)
  })

  test('round-trips exactly one chunk', async () => {
    const ak = randomBytes(32)
    const id = mediaId()
    const plaintext = randomBytes(PLAINTEXT_CHUNK_SIZE)
    const enc = await encryptAttachment(plaintext, ak, id)
    expect(enc.ciphertext.length).toBe(PLAINTEXT_CHUNK_SIZE + 16)
    const dec = await decryptAttachment(enc.ciphertext, ak, meta(enc), id)
    expect(constantTimeEqual(dec, plaintext)).toBe(true)
  })

  test('round-trips multiple chunks with a ragged final chunk', async () => {
    const ak = randomBytes(32)
    const id = mediaId()
    const plaintext = randomBytes(PLAINTEXT_CHUNK_SIZE * 2 + 500)
    const enc = await encryptAttachment(plaintext, ak, id)
    expect(enc.ciphertext.length).toBe(PLAINTEXT_CHUNK_SIZE * 2 + 16 * 2 + 500 + 16)
    const dec = await decryptAttachment(enc.ciphertext, ak, meta(enc), id)
    expect(constantTimeEqual(dec, plaintext)).toBe(true)
  })

  test('a fresh noncePrefix is generated on every encryption', async () => {
    const ak = randomBytes(32)
    const id = mediaId()
    const plaintext = randomBytes(100)
    const a = await encryptAttachment(plaintext, ak, id)
    const b = await encryptAttachment(plaintext, ak, id)
    expect(toBase64Url(a.noncePrefix)).not.toBe(toBase64Url(b.noncePrefix))
    expect(constantTimeEqual(a.ciphertext, b.ciphertext)).toBe(false)
  })
})

describe('decryptAttachment failure modes', () => {
  test('throws under the wrong attachment key', async () => {
    const id = mediaId()
    const enc = await encryptAttachment(randomBytes(5000), randomBytes(32), id)
    await expect(decryptAttachment(enc.ciphertext, randomBytes(32), meta(enc), id)).rejects.toThrow(
      AttachmentDecryptError,
    )
  })

  test('throws under the wrong mediaId (AAD mismatch)', async () => {
    const ak = randomBytes(32)
    const enc = await encryptAttachment(randomBytes(5000), ak, mediaId())
    await expect(decryptAttachment(enc.ciphertext, ak, meta(enc), mediaId())).rejects.toThrow(
      AttachmentDecryptError,
    )
  })

  test('throws when a middle chunk is bit-flipped', async () => {
    const ak = randomBytes(32)
    const id = mediaId()
    const enc = await encryptAttachment(randomBytes(PLAINTEXT_CHUNK_SIZE * 2 + 100), ak, id)
    const tampered = new Uint8Array(enc.ciphertext) as Bytes
    tampered[PLAINTEXT_CHUNK_SIZE] ^= 0xff // first byte of the second chunk
    await expect(decryptAttachment(tampered, ak, meta(enc), id)).rejects.toThrow(AttachmentDecryptError)
  })

  test('throws when trailing chunks are dropped (truncation)', async () => {
    const ak = randomBytes(32)
    const id = mediaId()
    const enc = await encryptAttachment(randomBytes(PLAINTEXT_CHUNK_SIZE * 3), ak, id)
    const truncated = enc.ciphertext.subarray(0, PLAINTEXT_CHUNK_SIZE + 16) as Bytes // keep only chunk 0
    await expect(decryptAttachment(truncated, ak, meta(enc), id)).rejects.toThrow(AttachmentDecryptError)
  })

  test('throws when extra trailing bytes are appended', async () => {
    const ak = randomBytes(32)
    const id = mediaId()
    const enc = await encryptAttachment(randomBytes(500), ak, id)
    const padded = new Uint8Array(enc.ciphertext.length + 10) as Bytes
    padded.set(enc.ciphertext)
    await expect(decryptAttachment(padded, ak, meta(enc), id)).rejects.toThrow(AttachmentDecryptError)
  })

  test('throws when plaintextSize in metadata is a lie (too large)', async () => {
    const ak = randomBytes(32)
    const id = mediaId()
    const enc = await encryptAttachment(randomBytes(500), ak, id)
    const lyingMeta = { ...meta(enc), plaintextSize: 5000 }
    await expect(decryptAttachment(enc.ciphertext, ak, lyingMeta, id)).rejects.toThrow(AttachmentDecryptError)
  })

  test('a chunk from a different attachment cannot be spliced in (per-chunk AAD binds mediaId)', async () => {
    const ak = randomBytes(32)
    const idA = mediaId()
    const idB = mediaId()
    const encA = await encryptAttachment(randomBytes(PLAINTEXT_CHUNK_SIZE), ak, idA)
    const encB = await encryptAttachment(randomBytes(PLAINTEXT_CHUNK_SIZE), ak, idB)
    // Try to decrypt B's ciphertext while claiming it belongs to A.
    await expect(decryptAttachment(encB.ciphertext, ak, meta(encB), idA)).rejects.toThrow(AttachmentDecryptError)
    expect(encA).toBeDefined()
  })

  test('throws on a malformed noncePrefix length', async () => {
    const ak = randomBytes(32)
    const id = mediaId()
    const enc = await encryptAttachment(randomBytes(100), ak, id)
    const badMeta = { noncePrefix: toBase64Url(randomBytes(4)), plaintextSize: enc.plaintextSize }
    await expect(decryptAttachment(enc.ciphertext, ak, badMeta, id)).rejects.toThrow(AttachmentDecryptError)
  })
})
