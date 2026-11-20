import { describe, expect, test } from 'bun:test'
import {
  canonicalHeader,
  decodeEnvelope,
  encodeEnvelope,
  EnvelopeError,
  isEnvelope,
  type EnvelopeHeader,
} from './envelope'

function sampleHeader(overrides: Partial<EnvelopeHeader> = {}): EnvelopeHeader {
  return {
    tnk: 1,
    id: '9f3c1e6a-7b2d-4c8e-9a1f-3d5b7c9e1a2f',
    alg: 'A256GCM',
    gen: 1,
    rk: 'PXk2QqzL9x',
    iv: 'kQ7fSabc-_1',
    plen: 4213,
    ...overrides,
  }
}

describe('isEnvelope', () => {
  test('detects a real envelope', () => {
    const env = encodeEnvelope(sampleHeader(), 'aGVsbG8')
    expect(isEnvelope(env)).toBe(true)
  })

  test('rejects plaintext frontmatter', () => {
    expect(isEnvelope('---\ndate: 2024-01-01\nsource: web\n---\n\nHello')).toBe(false)
  })

  test('rejects plain markdown with no frontmatter', () => {
    expect(isEnvelope('# Hello world')).toBe(false)
  })

  test('rejects empty content', () => {
    expect(isEnvelope('')).toBe(false)
  })

  test('rejects a lone opening delimiter with no newline', () => {
    expect(isEnvelope('---')).toBe(false)
  })
})

describe('encodeEnvelope / decodeEnvelope round-trip', () => {
  test('round-trips a short ciphertext', () => {
    const header = sampleHeader()
    const ciphertext = 'aGVsbG8gd29ybGQ'
    const encoded = encodeEnvelope(header, ciphertext)
    const decoded = decodeEnvelope(encoded)
    expect(decoded.header).toEqual(header)
    expect(decoded.ciphertext).toBe(ciphertext)
    expect(decoded.aad).toBe(canonicalHeader(header))
  })

  test('round-trips ciphertext long enough to wrap across lines', () => {
    const header = sampleHeader()
    const ciphertext = 'QW'.repeat(200) // well past WRAP_COLUMNS
    const encoded = encodeEnvelope(header, ciphertext)
    expect(encoded).toContain('\n')
    const decoded = decodeEnvelope(encoded)
    expect(decoded.ciphertext).toBe(ciphertext)
  })

  test('gen 0 round-trips (falsy but valid)', () => {
    const header = sampleHeader({ gen: 0, plen: 0 })
    const decoded = decodeEnvelope(encodeEnvelope(header, 'aGVsbG8'))
    expect(decoded.header.gen).toBe(0)
    expect(decoded.header.plen).toBe(0)
  })
})

describe('decodeEnvelope validation', () => {
  test('throws on missing opening delimiter', () => {
    expect(() => decodeEnvelope('tnk: 1\n---\naGVsbG8')).toThrow(EnvelopeError)
  })

  test('throws on missing closing delimiter', () => {
    expect(() => decodeEnvelope('---\ntnk: 1\nid: x\nalg: A256GCM\ngen: 1\nrk: a\niv: b\nplen: 1\n')).toThrow(
      EnvelopeError,
    )
  })

  test('throws on unknown header field (AAD-smuggling attempt)', () => {
    const raw =
      '---\ntnk: 1\nid: x\nalg: A256GCM\ngen: 1\nrk: a\niv: b\nplen: 1\nevil: injected\n---\naGVsbG8'
    expect(() => decodeEnvelope(raw)).toThrow(EnvelopeError)
  })

  test('throws on duplicate header field', () => {
    const raw = '---\ntnk: 1\ntnk: 1\nid: x\nalg: A256GCM\ngen: 1\nrk: a\niv: b\nplen: 1\n---\naGVsbG8'
    expect(() => decodeEnvelope(raw)).toThrow(EnvelopeError)
  })

  test('throws on missing header field', () => {
    const raw = '---\ntnk: 1\nid: x\nalg: A256GCM\ngen: 1\nrk: a\niv: b\n---\naGVsbG8'
    expect(() => decodeEnvelope(raw)).toThrow(EnvelopeError)
  })

  test('throws on unsupported envelope version', () => {
    const header = sampleHeader({ tnk: 2 as unknown as number })
    const encoded = encodeEnvelope(header, 'aGVsbG8')
    expect(() => decodeEnvelope(encoded)).toThrow(EnvelopeError)
  })

  test('throws on unsupported alg', () => {
    const raw = '---\ntnk: 1\nid: x\nalg: XCHACHA20\ngen: 1\nrk: a\niv: b\nplen: 1\n---\naGVsbG8'
    expect(() => decodeEnvelope(raw)).toThrow(EnvelopeError)
  })

  test('throws on empty record id', () => {
    const raw = '---\ntnk: 1\nid: \nalg: A256GCM\ngen: 1\nrk: a\niv: b\nplen: 1\n---\naGVsbG8'
    expect(() => decodeEnvelope(raw)).toThrow(EnvelopeError)
  })

  test('throws on non-base64url rk', () => {
    const raw = '---\ntnk: 1\nid: x\nalg: A256GCM\ngen: 1\nrk: not base64!\niv: b\nplen: 1\n---\naGVsbG8'
    expect(() => decodeEnvelope(raw)).toThrow(EnvelopeError)
  })

  test('throws on non-integer gen', () => {
    const raw = '---\ntnk: 1\nid: x\nalg: A256GCM\ngen: abc\nrk: a\niv: b\nplen: 1\n---\naGVsbG8'
    expect(() => decodeEnvelope(raw)).toThrow(EnvelopeError)
  })

  test('throws on negative-looking plen', () => {
    const raw = '---\ntnk: 1\nid: x\nalg: A256GCM\ngen: 1\nrk: a\niv: b\nplen: -1\n---\naGVsbG8'
    expect(() => decodeEnvelope(raw)).toThrow(EnvelopeError)
  })

  test('throws on empty ciphertext body', () => {
    const raw = '---\ntnk: 1\nid: x\nalg: A256GCM\ngen: 1\nrk: a\niv: b\nplen: 1\n---\n'
    expect(() => decodeEnvelope(raw)).toThrow(EnvelopeError)
  })

  test('throws on non-base64url ciphertext', () => {
    const raw = '---\ntnk: 1\nid: x\nalg: A256GCM\ngen: 1\nrk: a\niv: b\nplen: 1\n---\nnot ciphertext!!'
    expect(() => decodeEnvelope(raw)).toThrow(EnvelopeError)
  })
})

describe('canonicalHeader', () => {
  test('is stable field order regardless of input object key order', () => {
    const a = sampleHeader()
    const b = { plen: a.plen, iv: a.iv, rk: a.rk, gen: a.gen, alg: a.alg, id: a.id, tnk: a.tnk }
    expect(canonicalHeader(a)).toBe(canonicalHeader(b as EnvelopeHeader))
  })
})
