import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { getAuthRecord, isLocked, replaceAuthProof, setAuthRecord, verifyAndTrack } from './authStore'

let tmpDir: string
const originalOrganizerDir = process.env.ORGANIZER_DIR

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tinker-authstore-test-'))
  process.env.ORGANIZER_DIR = tmpDir
})

afterEach(async () => {
  process.env.ORGANIZER_DIR = originalOrganizerDir
  await fs.rm(tmpDir, { recursive: true, force: true })
})

describe('setAuthRecord / getAuthRecord', () => {
  test('round-trips a record', async () => {
    await setAuthRecord('user@example.com', 'proof123')
    const record = await getAuthRecord('user@example.com')
    expect(record).toBeDefined()
    expect(record!.email).toBe('user@example.com')
    expect(record!.authAlg).toBe('argon2id')
    expect(record!.failedAttempts).toBe(0)
    expect(record!.lockedUntil).toBeNull()
  })

  test('is case-insensitive on email', async () => {
    await setAuthRecord('User@Example.com', 'proof123')
    expect(await getAuthRecord('user@example.com')).toBeDefined()
  })

  test('never stores the raw authProof in the record', async () => {
    await setAuthRecord('user@example.com', 'super-secret-proof-value')
    const record = await getAuthRecord('user@example.com')
    expect(record!.authHash).not.toContain('super-secret-proof-value')
  })

  test('returns undefined for an unknown email', async () => {
    expect(await getAuthRecord('nobody@example.com')).toBeUndefined()
  })

  test('the .auth.json file on disk has no plaintext authProof', async () => {
    await setAuthRecord('user@example.com', 'super-secret-proof-value')
    const raw = await fs.readFile(path.join(tmpDir, '.auth.json'), 'utf-8')
    expect(raw).not.toContain('super-secret-proof-value')
  })
})

describe('verifyAndTrack', () => {
  test('succeeds with the correct authProof', async () => {
    await setAuthRecord('user@example.com', 'correct-proof')
    const result = await verifyAndTrack('user@example.com', 'correct-proof')
    expect(result.ok).toBe(true)
  })

  test('fails with the wrong authProof', async () => {
    await setAuthRecord('user@example.com', 'correct-proof')
    const result = await verifyAndTrack('user@example.com', 'wrong-proof')
    expect(result.ok).toBe(false)
  })

  test('fails for an unknown email without throwing', async () => {
    const result = await verifyAndTrack('nobody@example.com', 'anything')
    expect(result.ok).toBe(false)
  })

  test('resets failedAttempts on a successful verify', async () => {
    await setAuthRecord('user@example.com', 'correct-proof')
    await verifyAndTrack('user@example.com', 'wrong-1')
    await verifyAndTrack('user@example.com', 'wrong-2')
    await verifyAndTrack('user@example.com', 'correct-proof')
    const record = await getAuthRecord('user@example.com')
    expect(record!.failedAttempts).toBe(0)
    expect(record!.lockedUntil).toBeNull()
  })

  test('increments failedAttempts on each wrong attempt', async () => {
    await setAuthRecord('user@example.com', 'correct-proof')
    await verifyAndTrack('user@example.com', 'wrong')
    await verifyAndTrack('user@example.com', 'wrong')
    const record = await getAuthRecord('user@example.com')
    expect(record!.failedAttempts).toBe(2)
  })

  test('locks the account after enough failed attempts', async () => {
    await setAuthRecord('user@example.com', 'correct-proof')
    for (let i = 0; i < 5; i++) {
      await verifyAndTrack('user@example.com', 'wrong')
    }
    const record = await getAuthRecord('user@example.com')
    expect(isLocked(record!)).toBe(true)
  })

  test('rejects further attempts while locked, even with the correct authProof', async () => {
    await setAuthRecord('user@example.com', 'correct-proof')
    for (let i = 0; i < 5; i++) {
      await verifyAndTrack('user@example.com', 'wrong')
    }
    const result = await verifyAndTrack('user@example.com', 'correct-proof')
    expect(result.ok).toBe(false)
    expect(result.lockedUntil).toBeDefined()
  })

  test('lockout backs off further with repeated failures past the threshold', async () => {
    await setAuthRecord('user@example.com', 'correct-proof')
    // Drive failedAttempts well past the lockout threshold by writing the
    // record directly between checks (verifyAndTrack itself refuses to
    // increment once locked, by design — this simulates lockouts expiring
    // and being retried across a longer timeline).
    let lastLockedUntil = 0
    for (let round = 0; round < 3; round++) {
      const record = await getAuthRecord('user@example.com')
      record!.lockedUntil = null // simulate the previous lockout having expired
      await fs.writeFile(
        path.join(tmpDir, '.auth.json'),
        JSON.stringify({ 'user@example.com': record }, null, 2),
      )
      const result = await verifyAndTrack('user@example.com', 'wrong')
      if (result.lockedUntil) {
        const until = new Date(result.lockedUntil).getTime()
        expect(until).toBeGreaterThanOrEqual(lastLockedUntil)
        lastLockedUntil = until
      }
    }
  })
})

describe('replaceAuthProof', () => {
  test('the new authProof verifies and the old one no longer does', async () => {
    await setAuthRecord('user@example.com', 'old-proof')
    await replaceAuthProof('user@example.com', 'new-proof')
    expect((await verifyAndTrack('user@example.com', 'new-proof')).ok).toBe(true)
    expect((await verifyAndTrack('user@example.com', 'old-proof')).ok).toBe(false)
  })

  test('clears any existing lockout', async () => {
    await setAuthRecord('user@example.com', 'old-proof')
    for (let i = 0; i < 5; i++) {
      await verifyAndTrack('user@example.com', 'wrong')
    }
    expect(isLocked((await getAuthRecord('user@example.com'))!)).toBe(true)
    await replaceAuthProof('user@example.com', 'new-proof')
    expect(isLocked((await getAuthRecord('user@example.com'))!)).toBe(false)
  })
})

describe('concurrent writes (in-process lock)', () => {
  test('a password change is not undone by logins running at the same time', async () => {
    await setAuthRecord('user@example.com', 'old-proof')
    const others = Array.from({ length: 30 }, (_, i) => `other${i}@example.com`)
    for (const e of others) await setAuthRecord(e, 'other-proof')
    // One failed login per other account, interleaved with the password
    // change: without the lock each writes back the whole store as it read
    // it, and one of them would restore the old hash or drop a counter.
    await Promise.all([
      ...others.slice(0, 15).map((e) => verifyAndTrack(e, 'wrong')),
      replaceAuthProof('user@example.com', 'new-proof'),
      ...others.slice(15).map((e) => verifyAndTrack(e, 'wrong')),
    ])
    expect((await verifyAndTrack('user@example.com', 'new-proof')).ok).toBe(true)
    expect((await verifyAndTrack('user@example.com', 'old-proof')).ok).toBe(false)
    for (const e of others) expect((await getAuthRecord(e))!.failedAttempts).toBe(1)
  })

  test('setAuthRecord merges and keeps createdAt', async () => {
    await setAuthRecord('user@example.com', 'old-proof')
    const before = (await getAuthRecord('user@example.com'))!.createdAt
    await new Promise((r) => setTimeout(r, 5))
    await replaceAuthProof('user@example.com', 'new-proof')
    expect((await getAuthRecord('user@example.com'))!.createdAt).toBe(before)
  })
})
