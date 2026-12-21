import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  decodeSessionToken,
  encodeSessionToken,
  newCsrf,
  readCsrfCookie,
  sessionCookieName,
  sessionFromCookieHeader,
  sessionTokenFromCookies,
} from '@/lib/auth'

const env = { ...process.env }
let organizerDir = ''
beforeAll(() => {
  process.env.NEXTAUTH_SECRET = 'legacy-fixture-secret-legacy-fixture'
  process.env.NEXTAUTH_URL = 'http://localhost:3097'
  delete process.env.ADMIN_EMAIL
  // Reading a session looks the user up in `.users.json` (session epoch, display name) and
  // fails closed when it can't. `bun test` doesn't load `.env.local`, so without this the file
  // only passed when an earlier test file happened to leave ORGANIZER_DIR set.
  organizerDir = mkdtempSync(join(tmpdir(), 'tinker-auth-test-'))
  process.env.ORGANIZER_DIR = organizerDir
})
afterAll(() => {
  process.env = env
  rmSync(organizerDir, { recursive: true, force: true })
})

describe('session token (next-auth v4 compatible JWE)', () => {
  test('a cookie minted by next-auth@4 itself is accepted (session continuity)', async () => {
    // lib/__fixtures__/legacy-next-auth-session.txt was produced by
    // `next-auth/jwt` encode() with the secret above and an 80-year lifetime.
    const legacy = readFileSync(join(import.meta.dir, '__fixtures__', 'legacy-next-auth-session.txt'), 'utf8').trim()
    const token = await decodeSessionToken(legacy)
    expect(token?.email).toBe('legacy@example.com')
    expect(token?.name).toBe('Legacy User')

    const session = await sessionFromCookieHeader(`next-auth.session-token=${legacy}`)
    expect(session?.user?.email).toBe('legacy@example.com')
  })

  test('round-trips and uses the same compact JWE shape (5 parts, dir/A256GCM)', async () => {
    const raw = await encodeSessionToken({ email: 'a@b.co', name: 'A' })
    expect(raw.split('.')).toHaveLength(5)
    const header = JSON.parse(Buffer.from(raw.split('.')[0], 'base64url').toString())
    expect(header).toEqual({ alg: 'dir', enc: 'A256GCM' })
    expect((await decodeSessionToken(raw))?.email).toBe('a@b.co')
  })

  test('rejects a token sealed with another secret, a truncated token and garbage', async () => {
    const raw = await encodeSessionToken({ email: 'a@b.co' })
    process.env.NEXTAUTH_SECRET = 'a-different-secret-a-different-secret'
    expect(await decodeSessionToken(raw)).toBeNull()
    process.env.NEXTAUTH_SECRET = 'legacy-fixture-secret-legacy-fixture'
    expect(await decodeSessionToken(raw.slice(0, -4))).toBeNull()
    expect(await decodeSessionToken('not-a-token')).toBeNull()
    expect(await decodeSessionToken('')).toBeNull()
    expect(await decodeSessionToken(undefined)).toBeNull()
  })

  test('an expired token is rejected', async () => {
    const raw = await encodeSessionToken({ email: 'a@b.co' }, -3600)
    expect(await decodeSessionToken(raw)).toBeNull()
  })

  test('ADMIN_EMAIL is evaluated on every read, not frozen at sign-in', async () => {
    const raw = await encodeSessionToken({ email: 'boss@example.com' })
    expect((await sessionFromCookieHeader(`${sessionCookieName()}=${raw}`))?.user?.isAdmin).toBe(false)
    process.env.ADMIN_EMAIL = 'Boss@Example.com'
    expect((await sessionFromCookieHeader(`${sessionCookieName()}=${raw}`))?.user?.isAdmin).toBe(true)
    delete process.env.ADMIN_EMAIL
  })
})

describe('session cookie jar', () => {
  test('reassembles chunked cookies (.0, .1, ...) in numeric order', () => {
    const name = sessionCookieName()
    const jar = new Map([
      [`${name}.10`, 'C'],
      [`${name}.2`, 'B'],
      [`${name}.0`, 'A'],
      ['other', 'x'],
    ])
    expect(sessionTokenFromCookies(jar)).toBe('ABC')
  })

  test('ignores look-alike names', () => {
    const jar = new Map([[`${sessionCookieName()}-evil`, 'nope'], ['x-next-auth.session-token', 'nope']])
    expect(sessionTokenFromCookies(jar)).toBe('')
  })

  test('uses the __Secure- name under https', () => {
    process.env.NEXTAUTH_URL = 'https://notes.example.com'
    expect(sessionCookieName()).toBe('__Secure-next-auth.session-token')
    process.env.NEXTAUTH_URL = 'http://localhost:3097'
    expect(sessionCookieName()).toBe('next-auth.session-token')
  })
})

describe('csrf double-submit cookie', () => {
  test('a freshly minted cookie verifies; a tampered one does not', () => {
    const { token, cookie } = newCsrf()
    expect(readCsrfCookie(cookie)).toBe(token)
    expect(readCsrfCookie(`${token}x|${cookie.split('|')[1]}`)).toBeNull()
    expect(readCsrfCookie(`${token}|${'0'.repeat(64)}`)).toBeNull()
    expect(readCsrfCookie(token)).toBeNull()
    expect(readCsrfCookie(undefined)).toBeNull()
  })

  test('the hash is keyed by NEXTAUTH_SECRET', () => {
    const { cookie } = newCsrf()
    process.env.NEXTAUTH_SECRET = 'another-secret-another-secret-123'
    expect(readCsrfCookie(cookie)).toBeNull()
    process.env.NEXTAUTH_SECRET = 'legacy-fixture-secret-legacy-fixture'
  })
})
