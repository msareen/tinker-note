import { describe, expect, test } from 'bun:test'
import {
  base32ToBytes,
  bytesToBase32,
  formatRecoveryKey,
  generateRecoveryKey,
  normalizeRecoveryKeyInput,
  RECOVERY_KEY_BYTES,
} from './recovery'
import { constantTimeEqual, randomBytes } from './primitives'

describe('base32 encode/decode', () => {
  test('round-trips arbitrary byte lengths (0..16)', () => {
    for (let len = 0; len <= 16; len++) {
      const bytes = randomBytes(len)
      expect(base32ToBytes(bytesToBase32(bytes))).toEqual(bytes)
    }
  })

  test('uses only the RFC 4648 base32 alphabet', () => {
    const encoded = bytesToBase32(randomBytes(32))
    expect(encoded).toMatch(/^[A-Z2-7]+$/)
  })

  test('rejects an invalid character', () => {
    expect(() => base32ToBytes('AAAA1AAA')).toThrow() // '1' is not in the alphabet
    expect(() => base32ToBytes('AAAA0AAA')).toThrow() // '0' is not in the alphabet
  })
})

describe('generateRecoveryKey', () => {
  test('produces RECOVERY_KEY_BYTES of entropy', () => {
    expect(generateRecoveryKey().bytes.length).toBe(RECOVERY_KEY_BYTES)
  })

  test('two calls produce different keys', () => {
    const a = generateRecoveryKey()
    const b = generateRecoveryKey()
    expect(constantTimeEqual(a.bytes, b.bytes)).toBe(false)
  })

  test('formatted form is hyphen-grouped uppercase base32', () => {
    const { formatted } = generateRecoveryKey()
    expect(formatted).toMatch(/^[A-Z2-7]{4}(-[A-Z2-7]{4})*[A-Z2-7]{0,4}$/)
  })
})

describe('formatRecoveryKey / normalizeRecoveryKeyInput round-trip', () => {
  test('normalizing the formatted output recovers the original bytes', () => {
    const bytes = randomBytes(RECOVERY_KEY_BYTES)
    const formatted = formatRecoveryKey(bytes)
    expect(constantTimeEqual(normalizeRecoveryKeyInput(formatted), bytes)).toBe(true)
  })

  test('is tolerant of extra whitespace and lowercase input', () => {
    const bytes = randomBytes(RECOVERY_KEY_BYTES)
    const formatted = formatRecoveryKey(bytes)
    const messy = '  ' + formatted.toLowerCase().replace(/-/g, ' - ') + '  '
    expect(constantTimeEqual(normalizeRecoveryKeyInput(messy), bytes)).toBe(true)
  })

  test('throws on a key that decodes to the wrong length', () => {
    expect(() => normalizeRecoveryKeyInput('AAAA-AAAA')).toThrow()
  })

  test('a single-character typo changes the decoded bytes', () => {
    const bytes = randomBytes(RECOVERY_KEY_BYTES)
    const formatted = formatRecoveryKey(bytes)
    const corrupted = (formatted[0] === 'A' ? 'B' : 'A') + formatted.slice(1)
    const decoded = normalizeRecoveryKeyInput(corrupted)
    expect(constantTimeEqual(decoded, bytes)).toBe(false)
  })
})
