import { describe, expect, test } from 'bun:test'
import { describeApiError } from './tinker-api'

describe('describeApiError', () => {
  test('explains a plaintext write to an encrypted vault', () => {
    const msg = describeApiError({ error: 'vault-encrypted' }, 409)
    expect(msg).toContain('end-to-end encrypted')
    expect(msg).toContain('0.6.0')
  })

  test('explains an envelope write when the vault is gone', () => {
    expect(describeApiError({ error: 'no-vault' }, 409)).toContain('no vault')
  })

  test('explains unfinished enrollment', () => {
    expect(describeApiError({ error: 'enrollment-incomplete' }, 409)).toContain('enrollment')
  })

  test('passes other server errors through unchanged', () => {
    expect(describeApiError({ error: 'File already exists: a.md' }, 409)).toBe('File already exists: a.md')
  })

  test('falls back to the HTTP status', () => {
    expect(describeApiError(undefined, 502)).toBe('HTTP 502')
  })
})
