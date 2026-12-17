/**
 * Security-hardening Phase 4: accounts and credentials (S-08, S-09, S-10, S-11).
 * See feature/security-hardening/phase-4-accounts-and-credentials.md.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createSecurityHarness, type SecurityHarness } from '@/lib/testing/securityHarness'
import { getAuthRecord, resetFailureTracking, setAuthRecord, verifyAndTrack } from '@/lib/authStore'
import { addApiKey } from '@/lib/apiKeyStore'
import { resetAssertionReplayCache, verifyBearerAssertion } from '@/lib/apiKeyAuth'
import { readUsers, writeUsers, type UserEntry } from '@/lib/fileSystem'
import { encodeSessionToken, sessionCookieName } from '@/lib/auth'
import { expirePendingRegistrations } from '@/lib/registrationPolicy'

let h: SecurityHarness

beforeAll(async () => {
  h = await createSecurityHarness()
})
afterAll(async () => {
  await h.cleanup()
})
beforeEach(() => {
  process.env.TRUST_PROXY = '1' // the harness sets a distinct X-Forwarded-For per call
  resetFailureTracking()
  resetAssertionReplayCache()
})
afterEach(() => {
  delete process.env.TRUST_PROXY
  delete process.env.ADMIN_EMAIL
  delete process.env.REGISTRATION_DAILY_CAP
  delete process.env.PENDING_REGISTRATION_DAYS
  delete process.env.LOG_LEVEL
})

// ── helpers ──────────────────────────────────────────────────────────────────

async function signInAs(email: string, authProof: string, ip: string): Promise<{ status: number; url: string }> {
  const csrf = await h.call('/api/auth/csrf', { ip })
  const csrfCookie = csrf.headers.get('set-cookie')!.split(';')[0]
  const { csrfToken } = (await csrf.json()) as { csrfToken: string }
  const res = await h.call('/api/auth/callback/credentials', {
    method: 'POST',
    ip,
    cookie: csrfCookie,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ csrfToken, email, authProof, json: 'true' }),
  })
  return { status: res.status, url: ((await res.json()) as { url: string }).url }
}

function vaultInput() {
  const wrap = { alg: 'AES-KW', ct: 'ct' }
  return {
    version: 1,
    gen: 1,
    kekSource: 'login-password',
    kdf: { alg: 'argon2id', m: 8, t: 1, p: 1, salt: 'c2FsdA' },
    enrollment: { state: 'done' },
    wraps: { password: wrap, devices: {} },
    identity: { x25519Pub: 'pub', wrappedPriv: { iv: 'iv', ct: 'ct' } },
  }
}

function register(email: string, folderName: string) {
  return h.json('/api/auth/register', null, 'POST', { email, folderName, authProof: 'proof-' + email, vault: vaultInput() })
}

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')

async function keyFor(email: string, kid: string) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
  await addApiKey(email, {
    id: kid,
    label: 'test',
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    createdAt: new Date().toISOString(),
    expiresAt: null,
  })
  return (claims: Record<string, unknown> = {}) => {
    const now = Math.floor(Date.now() / 1000)
    const input = `${b64({ alg: 'EdDSA', typ: 'JWT', kid })}.${b64({ sub: email, iat: now, exp: now + 120, aud: 'tinkernote', ...claims })}`
    return `Bearer ${input}.${crypto.sign(null, Buffer.from(input), privateKey).toString('base64url')}`
  }
}

// ── S-08: lockout and enumeration ────────────────────────────────────────────

describe('S-08: sign-in lockout is per email and IP', () => {
  test('S-08: a stranger failing from their own address cannot lock the owner out', async () => {
    await setAuthRecord(h.alice.email, 'alice-proof')
    for (let i = 0; i < 8; i++) {
      const r = await signInAs(h.alice.email, 'guess-' + i, '198.51.100.66')
      expect(r.url).toContain('CredentialsSignin')
    }
    // the stranger is now locked, even with the right proof...
    expect((await signInAs(h.alice.email, 'alice-proof', '198.51.100.66')).url).toContain('CredentialsSignin')
    // ...but the owner, elsewhere, gets in
    const owner = await signInAs(h.alice.email, 'alice-proof', '203.0.113.5')
    expect(owner.status).toBe(200)
    expect(owner.url).not.toContain('error')
  })

  test('S-08: failures against unknown emails count against the caller address', async () => {
    await setAuthRecord(h.alice.email, 'alice-proof')
    for (let i = 0; i < 30; i++) await verifyAndTrack(`nobody${i}@example.com`, 'x', '198.51.100.9')
    expect((await signInAs(h.alice.email, 'alice-proof', '198.51.100.9')).url).toContain('CredentialsSignin')
    expect((await signInAs(h.alice.email, 'alice-proof', '203.0.113.6')).url).not.toContain('error')
  })

  test('S-08: an unknown email and a wrong proof look the same to the caller', async () => {
    await setAuthRecord(h.alice.email, 'alice-proof')
    const unknown = await signInAs('nobody@example.com', 'x', '198.51.100.20')
    const wrong = await signInAs(h.alice.email, 'x', '198.51.100.21')
    expect(unknown).toEqual(wrong)
  })
})

// ── S-09: registration ───────────────────────────────────────────────────────

describe('S-09: registration', () => {
  test('S-09: an existing email gets the same response as a new one, and nothing changes', async () => {
    await setAuthRecord(h.alice.email, 'alice-proof')
    const before = JSON.stringify(await readUsers())

    const fresh = await register('newcomer@example.com', 'newcomer')
    const dup = await register(h.alice.email, 'another-folder')

    expect(fresh.status).toBe(200)
    expect(dup.status).toBe(200)
    expect(dup.body).toEqual(fresh.body)

    const users = await readUsers()
    expect(users.filter((u) => u.email === h.alice.email).length).toBe(1)
    expect(users.find((u) => u.email === h.alice.email)!.folderName).toBe('alice')
    expect(users.some((u) => u.email === 'newcomer@example.com' && u.approval === 'pending')).toBe(true)
    expect(JSON.stringify(users.filter((u) => u.email === h.alice.email))).toBe(
      JSON.stringify(JSON.parse(before).filter((u: UserEntry) => u.email === h.alice.email)),
    )
    // alice's login still works with her own proof
    expect((await verifyAndTrack(h.alice.email, 'alice-proof', '203.0.113.50')).ok).toBe(true)
  })

  test('S-09: the 409 depends on the folder name only, never on the email', async () => {
    const forExisting = await register(h.alice.email, 'mallory') // folder taken
    const forFresh = await register('someone-else@example.com', 'mallory') // folder taken
    expect(forExisting.status).toBe(409)
    expect(forFresh.status).toBe(409)
  })

  test('S-09: an orphaned login record is not overwritten by a new registration', async () => {
    await setAuthRecord('orphan@example.com', 'the-original-proof') // no .users.json entry
    const res = await register('orphan@example.com', 'orphan-folder')
    expect(res.status).toBe(200)
    expect((await readUsers()).some((u) => u.email === 'orphan@example.com')).toBe(false)
    expect((await verifyAndTrack('orphan@example.com', 'the-original-proof', '203.0.113.51')).ok).toBe(true)
    await fs.access(path.join(h.root, 'orphan-folder')).then(
      () => {
        throw new Error('a folder was created for the ignored registration')
      },
      () => {},
    )
  })

  test('S-09: the admin email cannot be re-registered once it exists', async () => {
    process.env.ADMIN_EMAIL = h.alice.email
    const res = await register(h.alice.email, 'admin-takeover')
    expect(res.status).toBe(200) // looks like any other
    expect((await readUsers()).find((u) => u.email === h.alice.email)!.folderName).toBe('alice')
  })

  test('S-09: registration closes for the day once the cap is reached', async () => {
    process.env.REGISTRATION_DAILY_CAP = '1'
    // alice and mallory registered just now (the harness stamps registeredAt), so we are over
    const res = await register('latecomer@example.com', 'latecomer')
    expect(res.status).toBe(429)
  })

  test('S-09: stale pending registrations expire; approved, admin and non-empty ones do not', async () => {
    const old = new Date(Date.now() - 30 * 24 * 3600_000).toISOString()
    const base = await readUsers()
    const stale = (email: string, folder: string, approval: UserEntry['approval'] = 'pending'): UserEntry => ({
      email,
      folderName: folder,
      registeredAt: old,
      approval,
    })
    await writeUsers([
      ...base,
      stale('stale@example.com', 'stale'),
      stale('stale-notes@example.com', 'stale-notes'),
      stale('old-approved@example.com', 'old-approved', 'approved'),
      stale('boss@example.com', 'boss'),
    ])
    process.env.ADMIN_EMAIL = 'boss@example.com'
    await fs.mkdir(path.join(h.root, 'stale'), { recursive: true })
    await fs.writeFile(path.join(h.root, 'stale', '.vault.json'), '{}')
    await fs.mkdir(path.join(h.root, 'stale-notes'), { recursive: true })
    await fs.writeFile(path.join(h.root, 'stale-notes', '.vault.json'), '{}')
    await fs.writeFile(path.join(h.root, 'stale-notes', 'note.md'), 'real content')
    await setAuthRecord('stale@example.com', 'p')

    const removed = await expirePendingRegistrations()
    expect(removed.sort()).toEqual(['stale-notes@example.com', 'stale@example.com'])

    const emails = (await readUsers()).map((u) => u.email)
    expect(emails).toContain('old-approved@example.com')
    expect(emails).toContain('boss@example.com')
    expect(emails).not.toContain('stale@example.com')
    expect(await getAuthRecord('stale@example.com')).toBeUndefined()
    await expect(fs.access(path.join(h.root, 'stale'))).rejects.toThrow() // empty vault folder removed
    await fs.access(path.join(h.root, 'stale-notes', 'note.md')) // a folder with content is left alone
  })
})

// ── S-10: API key assertions and credential minting ─────────────────────────

describe('S-10: key assertions', () => {
  test('S-10: a normal short assertion without a jti still works (older CLIs)', async () => {
    const sign = await keyFor(h.alice.email, 'k-legacy')
    expect((await verifyBearerAssertion(sign()))?.email).toBe(h.alice.email)
  })

  test('S-10: an assertion claiming a long lifetime is rejected', async () => {
    const sign = await keyFor(h.alice.email, 'k-long')
    const now = Math.floor(Date.now() / 1000)
    expect(await verifyBearerAssertion(sign({ iat: now, exp: now + 3600 }))).toBeNull()
    expect(await verifyBearerAssertion(sign({ iat: now, exp: now + 300 }))).not.toBeNull()
  })

  test('S-10: a replayed jti is rejected; a fresh one is accepted', async () => {
    const sign = await keyFor(h.alice.email, 'k-jti')
    const captured = sign({ jti: 'one-time-id' })
    expect(await verifyBearerAssertion(captured)).not.toBeNull()
    expect(await verifyBearerAssertion(captured)).toBeNull()
    expect(await verifyBearerAssertion(sign({ jti: 'another-id' }))).not.toBeNull()
  })

  test('S-10: a jti is only remembered once the signature checked out', async () => {
    const sign = await keyFor(h.alice.email, 'k-forged')
    const good = sign({ jti: 'victim-id' })
    const forged = good.slice(0, -4) + 'AAAA'
    expect(await verifyBearerAssertion(forged)).toBeNull()
    expect(await verifyBearerAssertion(good)).not.toBeNull() // the forgery did not burn the id
  })

  test('S-10: POST /api/keys needs a browser session; a key cannot mint a successor', async () => {
    const sign = await keyFor(h.alice.email, 'k-mint')
    const viaKey = await h.call('/api/keys', {
      method: 'POST',
      headers: { authorization: sign(), 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'successor' }),
    })
    expect(viaKey.status).toBe(403)
    expect(((await viaKey.json()) as { error: string }).error).toBe('session-required')

    const viaSession = await h.json('/api/keys', h.alice, 'POST', { label: 'from the app' })
    expect(viaSession.status).toBe(200)
  })

  test('S-10: PUT /api/auth/password needs a browser session', async () => {
    const sign = await keyFor(h.alice.email, 'k-pw')
    const res = await h.call('/api/auth/password', {
      method: 'PUT',
      headers: { authorization: sign(), 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
    expect(res.status).toBe(403)
  })

  test('S-10: a key still reads (GET /api/keys, /api/version) as before', async () => {
    const sign = await keyFor(h.alice.email, 'k-read')
    expect((await h.call('/api/version', { headers: { authorization: sign({ jti: 'v1' }) } })).status).toBe(200)
    expect((await h.call('/api/keys', { headers: { authorization: sign({ jti: 'v2' }) } })).status).toBe(200)
  })
})

// ── S-11: sessions, Google, logging ─────────────────────────────────────────

describe('S-11: session epoch', () => {
  const cookieWithEpoch = async (email: string, epoch?: number) =>
    `${sessionCookieName()}=${await encodeSessionToken({ email, name: email, sub: email, ...(epoch === undefined ? {} : { epoch }) })}`

  test('S-11: a cookie with no epoch (issued before this change) still works', async () => {
    const res = await h.call('/api/version', { cookie: await cookieWithEpoch(h.mallory.email) })
    expect(res.status).toBe(200)
  })

  test('S-11: "sign out everywhere" ends every earlier cookie, and only for that user', async () => {
    const legacy = h.mallory.cookie // no epoch
    const epoch0 = await cookieWithEpoch(h.mallory.email, 0)
    expect((await h.call('/api/version', { cookie: legacy })).status).toBe(200)

    const out = await h.json('/api/auth/signout-all', h.mallory, 'POST')
    expect(out.status).toBe(200)

    expect((await h.call('/api/version', { cookie: legacy })).status).toBe(401)
    expect((await h.call('/api/version', { cookie: epoch0 })).status).toBe(401)
    expect((await (await h.call('/api/auth/session', { cookie: legacy })).json()) as object).toEqual({})
    // a cookie minted under the new epoch works
    expect((await h.call('/api/version', { cookie: await cookieWithEpoch(h.mallory.email, 1) })).status).toBe(200)
    // alice was not touched
    expect((await h.call('/api/version', { cookie: h.alice.cookie })).status).toBe(200)
  })

  test('S-11: signing in again after a bump issues a cookie that works', async () => {
    await setAuthRecord(h.mallory.email, 'm-proof')
    expect((await h.json('/api/auth/signout-all', { ...h.mallory, cookie: await cookieWithEpoch(h.mallory.email, 1) }, 'POST')).status).toBe(200)
    const csrf = await h.call('/api/auth/csrf', { ip: '203.0.113.90' })
    const csrfCookie = csrf.headers.get('set-cookie')!.split(';')[0]
    const { csrfToken } = (await csrf.json()) as { csrfToken: string }
    const res = await h.call('/api/auth/callback/credentials', {
      method: 'POST',
      ip: '203.0.113.90',
      cookie: csrfCookie,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ csrfToken, email: h.mallory.email, authProof: 'm-proof', json: 'true' }),
    })
    const setCookie = res.headers.get('set-cookie')!.split(';')[0]
    expect((await h.call('/api/version', { cookie: setCookie })).status).toBe(200)
  })

  test('S-11: sign-out-everywhere needs a session', async () => {
    expect((await h.json('/api/auth/signout-all', null, 'POST')).status).toBe(401)
  })
})

describe('session name', () => {
  const sessionName = async (cookie: string) =>
    ((await (await h.call('/api/auth/session', { cookie })).json()) as { user?: { name?: string } }).user?.name

  test('the session shows the account name from .users.json, including an older displayName', async () => {
    const before = await readUsers()
    try {
      const cookie = `${sessionCookieName()}=${await encodeSessionToken({ email: h.alice.email, sub: h.alice.email })}`
      await writeUsers(before.map((u) => (u.email === h.alice.email ? { ...u, name: undefined, displayName: 'Alice Display' } : u)))
      expect(await sessionName(cookie)).toBe('Alice Display')
      // `name` wins, and a rename shows without signing in again
      await writeUsers(before.map((u) => (u.email === h.alice.email ? { ...u, name: 'Alice Name', displayName: 'Alice Display' } : u)))
      expect(await sessionName(cookie)).toBe('Alice Name')
    } finally {
      await writeUsers(before)
    }
  })
})

describe('S-11: Google sign-in requires a verified email', () => {
  const idToken = (claims: Record<string, unknown>) => `${b64({ alg: 'none' })}.${b64(claims)}.sig`
  const realFetch = globalThis.fetch

  async function callback(claims: Record<string, unknown>) {
    process.env.GOOGLE_CLIENT_ID = 'cid'
    process.env.GOOGLE_CLIENT_SECRET = 'secret'
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ id_token: idToken(claims) }), { headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch
    try {
      return await h.call('/api/auth/callback/google?code=c&state=s', {
        cookie: 'next-auth.state=s; next-auth.pkce.code_verifier=v',
      })
    } finally {
      globalThis.fetch = realFetch
    }
  }

  afterEach(() => {
    delete process.env.GOOGLE_CLIENT_ID
    delete process.env.GOOGLE_CLIENT_SECRET
  })

  test('S-11: email_verified false is refused and issues no session', async () => {
    const res = await callback({ email: h.alice.email, email_verified: false })
    expect(res.headers.get('location')).toContain('error=AccessDenied')
    expect(res.headers.get('set-cookie') ?? '').not.toContain('session-token=ey')
  })

  test('S-11: a missing email_verified claim is refused', async () => {
    const res = await callback({ email: h.alice.email })
    expect(res.headers.get('location')).toContain('error=AccessDenied')
  })

  test('S-11: email_verified true signs an approved user in', async () => {
    const res = await callback({ email: h.alice.email, email_verified: true, name: 'Alice' })
    expect(res.headers.get('location')).not.toContain('error=')
    expect(res.headers.get('set-cookie') ?? '').toContain('session-token=')
  })
})

describe('S-11: default logs do not name notes or searches', () => {
  async function logged(fn: () => Promise<unknown>): Promise<string> {
    const spy = spyOn(console, 'log').mockImplementation(() => {})
    try {
      await fn()
      return spy.mock.calls.map((c) => c.join(' ')).join('\n')
    } finally {
      spy.mockRestore()
    }
  }

  test('S-11: a note read and a search leave no path or query in the default log', async () => {
    await fs.writeFile(path.join(h.alice.dir, 'secret-plans.md'), '---\ndate: x\n---\nhi')
    const out = await logged(async () => {
      await h.call('/api/files?path=secret-plans.md', { cookie: h.alice.cookie })
      await h.call('/api/search?q=hunter2-query', { cookie: h.alice.cookie })
    })
    expect(out).toContain('/api/files')
    expect(out).not.toContain('secret-plans')
    expect(out).not.toContain('hunter2-query')
  })

  test('S-11: LOG_LEVEL=debug brings the detail back', async () => {
    process.env.LOG_LEVEL = 'debug'
    const out = await logged(() => h.call('/api/search?q=debug-query', { cookie: h.alice.cookie }))
    expect(out).toContain('debug-query')
  })
})
