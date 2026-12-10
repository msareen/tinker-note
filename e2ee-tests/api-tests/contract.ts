/**
 * API contract recorder + differ (react-migration, testing.md §7).
 *
 *   record:  ORGANIZER_DIR=<dir> BASE=http://localhost:3097 bun e2ee-tests/api-tests/contract.ts record out.json
 *   compare: bun e2ee-tests/api-tests/contract.ts compare baseline.json candidate.json
 *
 * Replays a fixed, ordered sequence of requests (every route family, each with
 * no credential / a session cookie / a bad bearer) against a throwaway server
 * and records, per request, only what is part of the contract and stable across
 * runs: HTTP status, the `error` string, and the sorted top-level keys of a
 * JSON success body. `compare` fails on any difference, so two servers (the
 * old Next app and the new one) can be held to one contract.
 *
 * The server must be fresh (empty ORGANIZER_DIR) and started with the same
 * ORGANIZER_DIR, NEXTAUTH_URL (= BASE) and NEXTAUTH_SECRET.
 */
import fs from 'node:fs'
import path from 'node:path'
import * as keyring from '../../lib/crypto/keyring'

type Cred = 'none' | 'cookie' | 'bearer'
interface Ctx {
  base: string
  cookie: string
  vars: Record<string, string>
}
interface Step {
  label: string
  method: string
  path: string | ((c: Ctx) => string)
  body?: unknown | ((c: Ctx) => unknown)
  raw?: { body: BodyInit; type?: string }
  creds?: Cred[]
  headers?: Record<string, string>
  /** Pull values out of a JSON response for later steps. */
  capture?: (json: any, c: Ctx) => void
}
export interface Row {
  label: string
  status: number
  error?: string
  keys?: string[]
  redirect?: string
}

const ALL: Cred[] = ['none', 'cookie', 'bearer']
const COOKIE: Cred[] = ['cookie']

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)

function steps(): Step[] {
  const S: Step[] = []
  const add = (s: Step) => S.push(s)

  // ── unauthenticated surface and public routes ────────────────────────────
  for (const p of ['/api/files', '/api/folders', '/api/version', '/api/manifest', '/api/vault', '/api/vault/scan', '/api/keys', '/api/audit', '/api/recycle', '/api/media/list', '/api/order', '/api/app-state/recents', '/api/admin/users', '/api/blog/config', '/api/blog/status?path=a.md', '/api/share/status?path=a.md']) {
    add({ label: `GET ${p}`, method: 'GET', path: p, creds: ALL })
  }
  add({ label: 'GET /api/cli-auth', method: 'GET', path: '/api/cli-auth', creds: ALL })
  add({ label: 'GET /api/blog', method: 'GET', path: '/api/blog', creds: ALL })
  add({ label: 'GET /api/blog?blogSlug=nope', method: 'GET', path: '/api/blog?blogSlug=nope', creds: ALL })
  add({ label: 'GET /api/blog/post?blogSlug=nope&path=a.md', method: 'GET', path: '/api/blog/post?blogSlug=nope&path=a.md', creds: ALL })
  add({ label: 'GET /api/blog/media?blogSlug=nope&path=x.png', method: 'GET', path: '/api/blog/media?blogSlug=nope&path=x.png', creds: ALL })

  // ── files ────────────────────────────────────────────────────────────────
  add({ label: 'POST /api/folders', method: 'POST', path: '/api/folders', body: { path: 'notes' }, creds: COOKIE })
  add({ label: 'POST /api/folders (dup)', method: 'POST', path: '/api/folders', body: { path: 'notes' }, creds: COOKIE })
  add({ label: 'POST /api/folders (traversal)', method: 'POST', path: '/api/folders', body: { path: '../escape' }, creds: COOKIE })
  add({ label: 'POST /api/folders (empty)', method: 'POST', path: '/api/folders', body: {}, creds: COOKIE })
  add({ label: 'POST /api/files (plain content into encrypted vault)', method: 'POST', path: '/api/files', body: { path: 'notes/a.md', content: '# a\n' }, creds: COOKIE })
  add({ label: 'POST /api/files (non-md)', method: 'POST', path: '/api/files', body: { path: 'notes/a.txt', content: 'x' }, creds: COOKIE })
  add({ label: 'POST /api/files (traversal)', method: 'POST', path: '/api/files', body: { path: '../a.md', content: 'x' }, creds: COOKIE })
  add({ label: 'POST /api/files (bad body)', method: 'POST', path: '/api/files', body: {}, creds: COOKIE })
  add({ label: 'POST /api/files (no json)', method: 'POST', path: '/api/files', raw: { body: 'not json', type: 'text/plain' }, creds: COOKIE })
  add({ label: 'GET /api/files?path=missing.md', method: 'GET', path: '/api/files?path=missing.md', creds: COOKIE })
  add({ label: 'GET /api/files?path=../x', method: 'GET', path: '/api/files?path=../x.md', creds: COOKIE })
  add({ label: 'GET /api/files (tree)', method: 'GET', path: '/api/files', creds: COOKIE })
  add({ label: 'GET /api/files?invalidate=1', method: 'GET', path: '/api/files?invalidate=1', creds: COOKIE })
  add({ label: 'PUT /api/files (missing)', method: 'PUT', path: '/api/files', body: { path: 'nope.md', content: 'x' }, creds: COOKIE })
  add({ label: 'DELETE /api/files?path=missing.md', method: 'DELETE', path: '/api/files?path=missing.md', creds: COOKIE })
  add({ label: 'DELETE /api/files (no path)', method: 'DELETE', path: '/api/files', creds: COOKIE })
  add({ label: 'POST /api/files/rename (missing)', method: 'POST', path: '/api/files/rename', body: { oldPath: 'a.md', newPath: 'b.md' }, creds: COOKIE })
  add({ label: 'POST /api/files/rename (bad)', method: 'POST', path: '/api/files/rename', body: {}, creds: COOKIE })
  add({ label: 'POST /api/files/copy (missing)', method: 'POST', path: '/api/files/copy', body: { src: 'a.md', dest: 'b.md' }, creds: COOKIE })
  add({ label: 'DELETE /api/folders?path=notes', method: 'DELETE', path: '/api/folders?path=notes', creds: COOKIE })
  add({ label: 'DELETE /api/folders?path=missing', method: 'DELETE', path: '/api/folders?path=missing', creds: COOKIE })
  add({ label: 'GET /api/folders', method: 'GET', path: '/api/folders', creds: COOKIE })

  // ── manifest, search, render, order, app state ───────────────────────────
  add({ label: 'GET /api/manifest', method: 'GET', path: '/api/manifest', creds: COOKIE })
  add({ label: 'GET /api/search?q=a', method: 'GET', path: '/api/search?q=a', creds: COOKIE })
  add({ label: 'GET /api/search (no q)', method: 'GET', path: '/api/search', creds: COOKIE })
  add({ label: 'POST /api/render', method: 'POST', path: '/api/render', body: { content: '# hi\n\n- a\n- b' }, creds: ALL })
  add({ label: 'POST /api/render (bad)', method: 'POST', path: '/api/render', body: {}, creds: COOKIE })
  add({ label: 'GET /api/order', method: 'GET', path: '/api/order', creds: COOKIE })
  add({ label: 'PUT /api/order', method: 'PUT', path: '/api/order', body: { folderPath: '', order: ['notes'] }, creds: COOKIE })
  add({ label: 'PUT /api/order (batch)', method: 'PUT', path: '/api/order', body: { folders: [{ folderPath: '', order: ['notes'] }] }, creds: COOKIE })
  add({ label: 'PUT /api/order (bad)', method: 'PUT', path: '/api/order', body: {}, creds: COOKIE })
  add({ label: 'POST /api/order/pin', method: 'POST', path: '/api/order/pin', body: { path: 'notes', pinned: true }, creds: COOKIE })
  add({ label: 'POST /api/order/pin (bad)', method: 'POST', path: '/api/order/pin', body: {}, creds: COOKIE })
  add({ label: 'GET /api/app-state/recents', method: 'GET', path: '/api/app-state/recents', creds: COOKIE })
  add({ label: 'POST /api/app-state/recents', method: 'POST', path: '/api/app-state/recents', body: { path: 'a.md' }, creds: COOKIE })
  add({ label: 'GET /api/app-state/remote-mcp', method: 'GET', path: '/api/app-state/remote-mcp', creds: COOKIE })
  add({ label: 'PUT /api/app-state/remote-mcp', method: 'PUT', path: '/api/app-state/remote-mcp', body: { enabled: true }, creds: COOKIE })
  add({ label: 'GET /api/app-state/vault-skip', method: 'GET', path: '/api/app-state/vault-skip', creds: COOKIE })
  add({ label: 'PUT /api/app-state/vault-skip', method: 'PUT', path: '/api/app-state/vault-skip', body: { skipped: true }, creds: COOKIE })

  // ── recycle ──────────────────────────────────────────────────────────────
  add({ label: 'GET /api/recycle', method: 'GET', path: '/api/recycle', creds: COOKIE })
  add({ label: 'GET /api/recycle?id=nope', method: 'GET', path: '/api/recycle?id=nope', creds: COOKIE })
  add({ label: 'POST /api/recycle/restore (nope)', method: 'POST', path: '/api/recycle/restore', body: { id: 'nope' }, creds: COOKIE })
  add({ label: 'PUT /api/recycle (nope)', method: 'PUT', path: '/api/recycle', body: { id: 'nope', content: 'x' }, creds: COOKIE })
  add({ label: 'DELETE /api/recycle?id=nope', method: 'DELETE', path: '/api/recycle?id=nope', creds: COOKIE })
  add({ label: 'DELETE /api/recycle (empty)', method: 'DELETE', path: '/api/recycle', creds: COOKIE })

  // ── media ────────────────────────────────────────────────────────────────
  add({ label: 'GET /api/media/list', method: 'GET', path: '/api/media/list', creds: COOKIE })
  add({ label: 'GET /api/media?path=missing.png', method: 'GET', path: '/api/media?path=missing.png', creds: COOKIE })
  add({ label: 'GET /api/media?path=../x', method: 'GET', path: '/api/media?path=../x', creds: COOKIE })
  add({ label: 'GET /api/media (no path)', method: 'GET', path: '/api/media', creds: COOKIE })
  add({ label: 'DELETE /api/media?path=missing.png', method: 'DELETE', path: '/api/media?path=missing.png', creds: COOKIE })
  add({ label: 'PUT /api/media (missing)', method: 'PUT', path: '/api/media?path=missing.png', raw: { body: 'x', type: 'application/octet-stream' }, creds: COOKIE })
  add({ label: 'PATCH /api/media (rename missing)', method: 'PATCH', path: '/api/media', body: { path: 'missing.png', name: 'x' }, creds: COOKIE })
  add({ label: 'POST /api/media/upload (no file)', method: 'POST', path: '/api/media/upload', body: {}, creds: COOKIE })

  // ── vault, keys, audit ───────────────────────────────────────────────────
  add({ label: 'GET /api/vault', method: 'GET', path: '/api/vault', creds: COOKIE })
  add({ label: 'GET /api/vault/scan', method: 'GET', path: '/api/vault/scan', creds: COOKIE })
  add({ label: 'GET /api/vault/server-key', method: 'GET', path: '/api/vault/server-key', creds: COOKIE })
  add({ label: 'POST /api/vault/unlock', method: 'POST', path: '/api/vault/unlock', creds: COOKIE })
  add({ label: 'PUT /api/vault (bad)', method: 'PUT', path: '/api/vault', body: {}, creds: COOKIE })
  add({ label: 'DELETE /api/vault (no rev)', method: 'DELETE', path: '/api/vault', creds: COOKIE })
  add({ label: 'GET /api/keys', method: 'GET', path: '/api/keys', creds: COOKIE })
  add({ label: 'POST /api/keys (bad)', method: 'POST', path: '/api/keys', body: {}, creds: COOKIE })
  add({ label: 'POST /api/keys', method: 'POST', path: '/api/keys', body: { label: 'contract', expiresInDays: 1 }, creds: COOKIE, capture: (j, c) => { c.vars.keyId = j.keyId ?? j.id ?? '' } })
  add({ label: 'GET /api/keys (after create)', method: 'GET', path: '/api/keys', creds: COOKIE })
  add({ label: 'DELETE /api/keys (nope)', method: 'DELETE', path: '/api/keys?id=nope', creds: COOKIE })
  add({ label: 'DELETE /api/keys', method: 'DELETE', path: (c) => `/api/keys?id=${encodeURIComponent(c.vars.keyId ?? 'x')}`, creds: COOKIE })
  add({ label: 'GET /api/audit', method: 'GET', path: '/api/audit?limit=5', creds: COOKIE })
  add({ label: 'GET /api/version (cookie)', method: 'GET', path: '/api/version', creds: COOKIE })

  // ── blog, share ──────────────────────────────────────────────────────────
  add({ label: 'GET /api/blog/config', method: 'GET', path: '/api/blog/config', creds: COOKIE })
  add({ label: 'PUT /api/blog/config (short)', method: 'PUT', path: '/api/blog/config', body: { blogName: 'x', blogDisplayName: 'X' }, creds: COOKIE })
  add({ label: 'PUT /api/blog/config', method: 'PUT', path: '/api/blog/config', body: { blogName: 'contract-blog', blogDisplayName: 'Contract Blog' }, creds: COOKIE })
  add({ label: 'POST /api/blog/publish (no content)', method: 'POST', path: '/api/blog/publish', body: { path: 'a.md' }, creds: COOKIE })
  add({ label: 'POST /api/blog/publish', method: 'POST', path: '/api/blog/publish', body: { path: 'a.md', title: 'A', content: '# A\n\nhello' }, creds: COOKIE })
  add({ label: 'GET /api/blog/status', method: 'GET', path: '/api/blog/status?path=a.md', creds: COOKIE })
  add({ label: 'GET /api/blog (published)', method: 'GET', path: '/api/blog?blogSlug=contract-blog', creds: ['none'] })
  add({ label: 'GET /api/blog/post', method: 'GET', path: '/api/blog/post?blogSlug=contract-blog&path=a.md', creds: ['none'] })
  add({ label: 'POST /api/blog/unpublish', method: 'POST', path: '/api/blog/unpublish', body: { path: 'a.md' }, creds: COOKIE })
  add({ label: 'POST /api/blog/unpublish (again)', method: 'POST', path: '/api/blog/unpublish', body: { path: 'a.md' }, creds: COOKIE })
  add({ label: 'POST /api/share (no content)', method: 'POST', path: '/api/share', body: { path: 'a.md' }, creds: COOKIE })
  add({ label: 'POST /api/share', method: 'POST', path: '/api/share', body: { path: 'a.md', title: 'A', content: '# shared' }, creds: COOKIE, capture: (j, c) => { c.vars.token = j.token ?? '' } })
  add({ label: 'GET /api/share/status', method: 'GET', path: '/api/share/status?path=a.md', creds: COOKIE })
  add({ label: 'GET /share/<token>', method: 'GET', path: (c) => `/share/${c.vars.token ?? 'x'}`, creds: ['none'] })
  add({ label: 'GET /share/bad', method: 'GET', path: '/share/bad-token', creds: ['none'] })
  add({ label: 'DELETE /api/share', method: 'DELETE', path: '/api/share?path=a.md', creds: COOKIE })

  // ── AI (no GEMINI key in tests) ──────────────────────────────────────────
  add({ label: 'POST /api/ai/transform (bad)', method: 'POST', path: '/api/ai/transform', body: {}, creds: COOKIE })
  add({ label: 'POST /api/ai/transcribe-image (missing)', method: 'POST', path: '/api/ai/transcribe-image', body: { filename: 'nope.png' }, creds: COOKIE })
  add({ label: 'POST /api/ai/transcribe (no audio)', method: 'POST', path: '/api/ai/transcribe', body: {}, creds: COOKIE })

  // ── admin and signup ─────────────────────────────────────────────────────
  add({ label: 'GET /api/admin/users (non-admin)', method: 'GET', path: '/api/admin/users', creds: COOKIE })
  add({ label: 'POST /api/admin/users (non-admin)', method: 'POST', path: '/api/admin/users', body: { email: 'x@y.z', action: 'approve' }, creds: COOKIE })
  add({ label: 'POST /api/signup (cookie, existing user)', method: 'POST', path: '/api/signup', body: { folderName: 'whatever' }, creds: COOKIE })
  add({ label: 'POST /api/signup (none)', method: 'POST', path: '/api/signup', body: {}, creds: ['none'] })

  // ── /api/auth/* (no session needed, rate limited) ────────────────────────
  add({ label: 'POST /api/auth/salt', method: 'POST', path: '/api/auth/salt', body: { email: 'nobody@example.com' }, creds: ['none'] })
  add({ label: 'POST /api/auth/salt (no email)', method: 'POST', path: '/api/auth/salt', body: {}, creds: ['none'] })
  add({ label: 'POST /api/auth/server-key', method: 'POST', path: '/api/auth/server-key', body: { email: 'a@b.co' }, creds: ['none'] })
  add({ label: 'POST /api/auth/register (bad)', method: 'POST', path: '/api/auth/register', body: {}, creds: ['none'] })
  add({ label: 'PUT /api/auth/password (none)', method: 'PUT', path: '/api/auth/password', body: {}, creds: ['none'] })
  add({ label: 'PUT /api/auth/password (bad)', method: 'PUT', path: '/api/auth/password', body: {}, creds: COOKIE })
  add({ label: 'POST /api/auth/recover/challenge', method: 'POST', path: '/api/auth/recover/challenge', body: { email: 'nobody@example.com' }, creds: ['none'] })
  add({ label: 'POST /api/auth/recover (bad)', method: 'POST', path: '/api/auth/recover', body: {}, creds: ['none'] })
  add({ label: 'POST /api/auth/reset (bad)', method: 'POST', path: '/api/auth/reset', body: {}, creds: ['none'] })

  // ── pages: redirects and statuses (no body comparison) ───────────────────
  for (const p of ['/', '/editor', '/editor/notes/a.md', '/login', '/register', '/reset', '/cli-auth?pub=x', '/signup', '/signup/complete', '/pending', '/discover', '/blog', '/blog/nope', '/blog/nope/x', '/mcp', '/mcp/health', '/nope', '/manifest.json', '/favicon.ico', '/icons/192x192.png']) {
    add({ label: `PAGE ${p}`, method: 'GET', path: p, creds: ['none', 'cookie'], headers: { accept: 'text/html' } })
  }
  return S
}

async function run(base: string, dir: string): Promise<Row[]> {
  const email = 'contract@example.com'
  const password = 'correct horse battery staple'
  const { vault, authProof } = await keyring.createVault(password, 'login-password')
  const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`

  const reg = await fetch(`${base}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip() },
    body: JSON.stringify({ email, name: 'Contract', folderName: 'contract', authProof, vault }),
  })
  if (!reg.ok) throw new Error(`register ${reg.status}: ${await reg.text()}`)
  const usersFile = path.join(dir, '.users.json')
  const users = JSON.parse(fs.readFileSync(usersFile, 'utf8'))
  for (const u of users) if (u.email === email) u.approval = 'approved'
  fs.writeFileSync(usersFile, JSON.stringify(users, null, 2))

  const jar: Record<string, string> = {}
  const absorb = (res: Response) => {
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';')
      const eq = pair.indexOf('=')
      jar[pair.slice(0, eq)] = pair.slice(eq + 1)
    }
  }
  const csrfRes = await fetch(`${base}/api/auth/csrf`)
  absorb(csrfRes)
  const { csrfToken } = (await csrfRes.json()) as { csrfToken: string }
  const login = await fetch(`${base}/api/auth/callback/credentials`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), 'X-Forwarded-For': ip() },
    body: new URLSearchParams({ csrfToken, email, authProof: authProof!, json: 'true' }),
  })
  absorb(login)
  const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ')
  if (!cookie.includes('session-token')) throw new Error(`sign-in failed: ${login.status}`)

  const ctx: Ctx = { base, cookie, vars: {} }
  const rows: Row[] = []

  for (const step of steps()) {
    for (const cred of step.creds ?? ALL) {
      const url = typeof step.path === 'function' ? step.path(ctx) : step.path
      const headers: Record<string, string> = { 'X-Forwarded-For': ip(), ...(step.headers ?? {}) }
      if (cred === 'cookie') headers.Cookie = cookie
      if (cred === 'bearer') headers.Authorization = 'Bearer not-a-real-assertion'
      let body: BodyInit | undefined
      if (step.raw) {
        body = step.raw.body
        if (step.raw.type) headers['Content-Type'] = step.raw.type
      } else if (step.body !== undefined) {
        headers['Content-Type'] = 'application/json'
        body = JSON.stringify(typeof step.body === 'function' ? (step.body as (c: Ctx) => unknown)(ctx) : step.body)
      }
      let res: Response
      try {
        res = await fetch(`${base}${url}`, { method: step.method, headers, body, redirect: 'manual' })
      } catch (err) {
        rows.push({ label: `${step.label} [${cred}]`, status: -1, error: String(err) })
        continue
      }
      const row: Row = { label: `${step.label} [${cred}]`, status: res.status }
      const location = res.headers.get('location')
      if (location) row.redirect = location.replace(base, '')
      const type = res.headers.get('content-type') ?? ''
      const isPage = step.label.startsWith('PAGE ')
      if (!isPage && type.includes('application/json')) {
        const text = await res.text()
        try {
          const json = JSON.parse(text)
          if (json && typeof json === 'object') {
            if (typeof json.error === 'string') row.error = json.error
            if (res.ok && !Array.isArray(json)) row.keys = Object.keys(json).sort()
          }
          if (cred === 'cookie' && res.ok && step.capture) step.capture(json, ctx)
        } catch {
          row.error = '<invalid json>'
        }
      } else {
        await res.arrayBuffer().catch(() => undefined)
      }
      rows.push(row)
    }
  }
  return rows
}

function compare(aFile: string, bFile: string): number {
  const a: Row[] = JSON.parse(fs.readFileSync(aFile, 'utf8'))
  const b: Row[] = JSON.parse(fs.readFileSync(bFile, 'utf8'))
  const bBy = new Map(b.map((r) => [r.label, r]))
  let diffs = 0
  for (const ra of a) {
    const rb = bBy.get(ra.label)
    if (!rb) {
      console.log(`MISSING   ${ra.label}`)
      diffs++
      continue
    }
    const sa = JSON.stringify(ra)
    const sb = JSON.stringify(rb)
    if (sa !== sb) {
      console.log(`DIFF      ${ra.label}\n   baseline : ${sa}\n   candidate: ${sb}`)
      diffs++
    }
  }
  const aSet = new Set(a.map((r) => r.label))
  for (const rb of b) if (!aSet.has(rb.label)) console.log(`EXTRA     ${rb.label}`)
  console.log(`\n${a.length} baseline rows, ${b.length} candidate rows, ${diffs} difference(s)`)
  return diffs === 0 ? 0 : 1
}

const [cmd, ...args] = process.argv.slice(2)
if (cmd === 'record') {
  const base = process.env.BASE ?? 'http://localhost:3097'
  const dir = process.env.ORGANIZER_DIR
  if (!dir || !args[0]) {
    console.error('usage: ORGANIZER_DIR=... BASE=... bun contract.ts record <out.json>')
    process.exit(2)
  }
  const rows = await run(base, dir)
  fs.writeFileSync(args[0], JSON.stringify(rows, null, 2))
  console.log(`recorded ${rows.length} requests -> ${args[0]}`)
} else if (cmd === 'compare' && args.length === 2) {
  process.exit(compare(args[0], args[1]))
} else {
  console.error('usage: contract.ts record <out.json> | compare <baseline.json> <candidate.json>')
  process.exit(2)
}
