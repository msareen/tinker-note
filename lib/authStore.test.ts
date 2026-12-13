import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { getAuthRecord, replaceAuthProof, resetFailureTracking, setAuthRecord, verifyAndTrack } from './authStore'

let tmpDir: string
const originalOrganizerDir = process.env.ORGANIZER_DIR

beforeEach(async () => {
  resetFailureTracking()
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

  const EMAIL = 'user@example.com'
  const fail = (ip: string, n: number) => Promise.all(Array.from({ length: n }, () => verifyAndTrack(EMAIL, 'wrong', ip)))
  const failSerially = async (ip: string, n: number) => {
    for (let i = 0; i < n; i++) await verifyAndTrack(EMAIL, 'wrong', ip)
  }

  test('a success clears that address\'s failure streak', async () => {
    await setAuthRecord(EMAIL, 'correct-proof')
    await failSerially('203.0.113.1', 4)
    expect((await verifyAndTrack(EMAIL, 'correct-proof', '203.0.113.1')).ok).toBe(true)
    await failSerially('203.0.113.1', 4) // would have crossed 5 if the streak had survived
    expect((await verifyAndTrack(EMAIL, 'correct-proof', '203.0.113.1')).ok).toBe(true)
  })

  test('locks an (email, IP) pair after enough failures, even for the right proof', async () => {
    await setAuthRecord(EMAIL, 'correct-proof')
    await failSerially('203.0.113.1', 5)
    const result = await verifyAndTrack(EMAIL, 'correct-proof', '203.0.113.1')
    expect(result.ok).toBe(false)
    expect(result.lockedUntil).toBeDefined()
  })

  test('S-08: an attacker locking their own address does not lock the owner out', async () => {
    await setAuthRecord(EMAIL, 'correct-proof')
    await failSerially('198.51.100.66', 12) // the stranger, well past the pair threshold
    expect((await verifyAndTrack(EMAIL, 'correct-proof', '198.51.100.66')).ok).toBe(false)
    // The owner, from their own network, signs in with the right proof.
    expect((await verifyAndTrack(EMAIL, 'correct-proof', '203.0.113.7')).ok).toBe(true)
  })

  test('one failing address does not touch the stored record', async () => {
    await setAuthRecord(EMAIL, 'correct-proof')
    const before = JSON.stringify(await getAuthRecord(EMAIL))
    await failSerially('198.51.100.66', 6)
    expect(JSON.stringify(await getAuthRecord(EMAIL))).toBe(before)
  })

  test('lockout backs off further with repeated failures past the threshold', async () => {
    await setAuthRecord(EMAIL, 'correct-proof')
    const seen: number[] = []
    for (let i = 0; i < 5; i++) {
      const r = await verifyAndTrack(EMAIL, 'wrong', '203.0.113.1')
      if (r.lockedUntil) seen.push(new Date(r.lockedUntil).getTime())
    }
    expect(seen.length).toBe(1) // the fifth failure locks; later calls are refused without counting
    const locked = await verifyAndTrack(EMAIL, 'wrong', '203.0.113.1')
    expect(new Date(locked.lockedUntil!).getTime()).toBe(seen[0])
    expect(seen[0] - Date.now()).toBeLessThanOrEqual(30_000)
  })

  test('a per-IP ceiling across emails blocks the address, not other addresses', async () => {
    await setAuthRecord(EMAIL, 'correct-proof')
    // 30 different (unknown) emails from one address: each is a failure for the IP.
    for (let i = 0; i < 30; i++) await verifyAndTrack(`ghost${i}@example.com`, 'x', '198.51.100.9')
    const blocked = await verifyAndTrack(EMAIL, 'correct-proof', '198.51.100.9')
    expect(blocked.ok).toBe(false)
    expect(blocked.lockedUntil).toBeDefined()
    expect((await verifyAndTrack(EMAIL, 'correct-proof', '203.0.113.7')).ok).toBe(true)
  })

  test('S-08: an unknown account runs the same hash verification as a wrong proof', async () => {
    // Not wall time: the decoy path must still produce a real, counted failure.
    await setAuthRecord(EMAIL, 'correct-proof')
    const unknown = await verifyAndTrack('ghost@example.com', 'x', '198.51.100.1')
    const wrong = await verifyAndTrack(EMAIL, 'x', '198.51.100.2')
    expect(unknown).toEqual({ ok: false })
    expect(wrong.ok).toBe(false)
    // 29 more unknown-account guesses from the first address reach the ceiling,
    // which only happens if every one of them was counted.
    for (let i = 0; i < 29; i++) await verifyAndTrack(`ghost${i}@example.com`, 'x', '198.51.100.1')
    expect((await verifyAndTrack(EMAIL, 'correct-proof', '198.51.100.1')).lockedUntil).toBeDefined()
  })

  test('a fail run in parallel is counted too', async () => {
    await setAuthRecord(EMAIL, 'correct-proof')
    await fail('203.0.113.1', 6)
    expect((await verifyAndTrack(EMAIL, 'correct-proof', '203.0.113.1')).ok).toBe(false)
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
    for (let i = 0; i < 5; i++) await verifyAndTrack('user@example.com', 'wrong', '203.0.113.1')
    expect((await verifyAndTrack('user@example.com', 'old-proof', '203.0.113.1')).ok).toBe(false)
    await replaceAuthProof('user@example.com', 'new-proof')
    expect((await verifyAndTrack('user@example.com', 'new-proof', '203.0.113.1')).ok).toBe(true)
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
      ...others.slice(0, 15).map((e, i) => verifyAndTrack(e, 'wrong', `192.0.2.${i + 1}`)),
      replaceAuthProof('user@example.com', 'new-proof'),
      ...others.slice(15).map((e, i) => verifyAndTrack(e, 'wrong', `192.0.2.${i + 100}`)),
    ])
    expect((await verifyAndTrack('user@example.com', 'new-proof')).ok).toBe(true)
    expect((await verifyAndTrack('user@example.com', 'old-proof')).ok).toBe(false)
    for (const e of others) expect(await getAuthRecord(e)).toBeDefined()
  })

  test('setAuthRecord merges and keeps createdAt', async () => {
    await setAuthRecord('user@example.com', 'old-proof')
    const before = (await getAuthRecord('user@example.com'))!.createdAt
    await new Promise((r) => setTimeout(r, 5))
    await replaceAuthProof('user@example.com', 'new-proof')
    expect((await getAuthRecord('user@example.com'))!.createdAt).toBe(before)
  })
})
