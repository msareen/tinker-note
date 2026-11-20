import { describe, expect, test } from 'bun:test'
import { randomUUID } from 'crypto'
import { decryptNote, encryptNote } from './records'
import { decodeEnvelope, isEnvelope } from './envelope'
import { randomBytes } from './primitives'

function newRecordOptions() {
  return { id: randomUUID(), gen: 1 }
}

describe('encryptNote / decryptNote round-trip', () => {
  test('round-trips empty, ASCII, emoji, CRLF and frontmatter-shaped content', async () => {
    const vkWrap = randomBytes(32)
    const cases = [
      '',
      'hello world',
      '🔒 emoji note with 日本語 mixed in',
      'line one\r\nline two\r\n',
      '---\ntitle: Something\n---\n\nBody text with its own frontmatter-looking header.',
    ]
    for (const plaintext of cases) {
      const envelope = await encryptNote(plaintext, vkWrap, newRecordOptions())
      expect(await decryptNote(envelope, vkWrap)).toBe(plaintext)
    }
  })

  test('round-trips a large (1MB) note', async () => {
    const vkWrap = randomBytes(32)
    const plaintext = 'x'.repeat(1024 * 1024)
    const envelope = await encryptNote(plaintext, vkWrap, newRecordOptions())
    expect(await decryptNote(envelope, vkWrap)).toBe(plaintext)
  })

  test('the produced envelope is detected as an envelope', async () => {
    const vkWrap = randomBytes(32)
    const envelope = await encryptNote('hello', vkWrap, newRecordOptions())
    expect(isEnvelope(envelope)).toBe(true)
  })

  test('preserves the supplied id and gen in the header', async () => {
    const vkWrap = randomBytes(32)
    const options = { id: randomUUID(), gen: 7 }
    const envelope = await encryptNote('hello', vkWrap, options)
    const { header } = decodeEnvelope(envelope)
    expect(header.id).toBe(options.id)
    expect(header.gen).toBe(7)
    expect(header.plen).toBe('hello'.length)
  })

  test('two saves of the same note use different Record Keys and ciphertext', async () => {
    // A regenerated RK per save is what makes AES-GCM nonce reuse a
    // non-problem — this pins that behavior down.
    const vkWrap = randomBytes(32)
    const options = newRecordOptions()
    const a = await encryptNote('same content', vkWrap, options)
    const b = await encryptNote('same content', vkWrap, options)
    const headerA = decodeEnvelope(a).header
    const headerB = decodeEnvelope(b).header
    expect(headerA.rk).not.toBe(headerB.rk)
    expect(headerA.iv).not.toBe(headerB.iv)
    expect(decodeEnvelope(a).ciphertext).not.toBe(decodeEnvelope(b).ciphertext)
  })
})

describe('decryptNote failure modes', () => {
  test('throws under the wrong Vault Key', async () => {
    const envelope = await encryptNote('secret', randomBytes(32), newRecordOptions())
    await expect(decryptNote(envelope, randomBytes(32))).rejects.toThrow()
  })

  test('throws when the ciphertext body is tampered with', async () => {
    const vkWrap = randomBytes(32)
    const envelope = await encryptNote('a reasonably long secret note body', vkWrap, newRecordOptions())
    // Flip the first character of the last non-empty line (part of the
    // wrapped, base64url-encoded ciphertext body).
    const lines = envelope.split('\n')
    const lastCtLineIdx = lines.length - 1 - [...lines].reverse().findIndex((l) => l.trim().length > 0)
    const original = lines[lastCtLineIdx]
    lines[lastCtLineIdx] = (original[0] === 'A' ? 'B' : 'A') + original.slice(1)
    const tamperedEnvelope = lines.join('\n')
    expect(tamperedEnvelope).not.toBe(envelope)
    await expect(decryptNote(tamperedEnvelope, vkWrap)).rejects.toThrow()
  })

  test('throws when the header id is tampered with (AAD substitution attack)', async () => {
    const vkWrap = randomBytes(32)
    const envelope = await encryptNote('secret', vkWrap, newRecordOptions())
    const tampered = envelope.replace(/id: [^\n]+/, `id: ${randomUUID()}`)
    expect(tampered).not.toBe(envelope)
    await expect(decryptNote(tampered, vkWrap)).rejects.toThrow()
  })

  test('throws when the header gen is tampered with', async () => {
    const vkWrap = randomBytes(32)
    const envelope = await encryptNote('secret', vkWrap, { id: randomUUID(), gen: 1 })
    const tampered = envelope.replace(/gen: 1/, 'gen: 2')
    expect(tampered).not.toBe(envelope)
    await expect(decryptNote(tampered, vkWrap)).rejects.toThrow()
  })

  test('throws on a malformed (non-envelope) input', async () => {
    await expect(decryptNote('not an envelope at all', randomBytes(32))).rejects.toThrow()
  })

  test('throws when the wrapped record key itself is corrupted', async () => {
    const vkWrap = randomBytes(32)
    const envelope = await encryptNote('secret', vkWrap, newRecordOptions())
    const tampered = envelope.replace(/rk: [A-Za-z0-9_-]+/, 'rk: ' + 'A'.repeat(54))
    await expect(decryptNote(tampered, vkWrap)).rejects.toThrow()
  })
})
