import { beforeEach, describe, expect, test } from 'bun:test'
import { _resetAllForTests, checkRateLimit, resetRateLimit } from './rateLimit'

beforeEach(() => _resetAllForTests())

describe('checkRateLimit', () => {
  test('allows requests up to maxAttempts within the window', () => {
    const opts = { maxAttempts: 3, windowMs: 60_000 }
    expect(checkRateLimit('k', opts)).toBe(true)
    expect(checkRateLimit('k', opts)).toBe(true)
    expect(checkRateLimit('k', opts)).toBe(true)
  })

  test('rejects the request that exceeds maxAttempts', () => {
    const opts = { maxAttempts: 2, windowMs: 60_000 }
    expect(checkRateLimit('k', opts)).toBe(true)
    expect(checkRateLimit('k', opts)).toBe(true)
    expect(checkRateLimit('k', opts)).toBe(false)
  })

  test('keeps rejecting further requests once the window is spent', () => {
    const opts = { maxAttempts: 1, windowMs: 60_000 }
    expect(checkRateLimit('k', opts)).toBe(true)
    expect(checkRateLimit('k', opts)).toBe(false)
    expect(checkRateLimit('k', opts)).toBe(false)
  })

  test('different keys have independent windows', () => {
    const opts = { maxAttempts: 1, windowMs: 60_000 }
    expect(checkRateLimit('a', opts)).toBe(true)
    expect(checkRateLimit('b', opts)).toBe(true)
    expect(checkRateLimit('a', opts)).toBe(false)
    expect(checkRateLimit('b', opts)).toBe(false)
  })

  test('resets after the window elapses', async () => {
    const opts = { maxAttempts: 1, windowMs: 20 }
    expect(checkRateLimit('k', opts)).toBe(true)
    expect(checkRateLimit('k', opts)).toBe(false)
    await new Promise((r) => setTimeout(r, 40))
    expect(checkRateLimit('k', opts)).toBe(true)
  })
})

describe('resetRateLimit', () => {
  test('clears a key early, e.g. after a successful login', () => {
    const opts = { maxAttempts: 1, windowMs: 60_000 }
    expect(checkRateLimit('k', opts)).toBe(true)
    expect(checkRateLimit('k', opts)).toBe(false)
    resetRateLimit('k')
    expect(checkRateLimit('k', opts)).toBe(true)
  })

  test('is a no-op for an untracked key', () => {
    expect(() => resetRateLimit('never-seen')).not.toThrow()
  })
})
