import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isTrustedSender, OpenExternalSchema, ServerUrlSchema, SettingsPatchSchema } from '../shared/ipc'
import { isAssetPath, isServerOnlyPath, resolveAppFile } from './appPaths'
import { CookieJar } from './cookieJar'
import { Logger, scrub } from './logger'
import { buildMenuTemplate } from './menu'
import { createProxy, isProxiedPath, rewriteOrigin } from './proxy'
import { APP_CSP, decideNavigation, isPermissionAllowed, WEB_PREFERENCES } from './security'
import { SettingsStore } from './settingsStore'
import { sanitizeBounds } from './windowState'

const ROOT = path.resolve('/srv/renderer')

describe('app:// path resolution', () => {
  test('normal assets resolve inside the root', () => {
    expect(resolveAppFile(ROOT, '/assets/a.js')).toBe(path.join(ROOT, 'assets', 'a.js'))
    expect(resolveAppFile(ROOT, '/index.html')).toBe(path.join(ROOT, 'index.html'))
  })
  test('traversal in every spelling is refused', () => {
    for (const p of ['/../../etc/passwd', '/assets/../../secret', '/%2e%2e/%2e%2e/etc/passwd', '/..%2f..%2fetc/passwd', '/a/%2E%2E/%2E%2E/b', '/..\\..\\win.ini', '/x%00.js', '/%']) {
      expect(resolveAppFile(ROOT, p), p).toBeNull()
    }
  })
  test('classifies assets, client routes and server-only pages', () => {
    expect(isAssetPath('/assets/x.js')).toBe(true)
    expect(isAssetPath('/editor')).toBe(false)
    expect(isServerOnlyPath('/blog/foo')).toBe(true)
    expect(isServerOnlyPath('/discover')).toBe(true)
    expect(isServerOnlyPath('/editor')).toBe(false)
  })
})

describe('navigation and permissions', () => {
  test('only the app origin loads in the window; https goes to the browser; the rest is denied', () => {
    expect(decideNavigation('app://tinker/editor')).toEqual({ action: 'allow' })
    expect(decideNavigation('https://example.com/x')).toEqual({ action: 'external', url: 'https://example.com/x' })
    for (const u of ['http://example.com', 'file:///c:/x', 'javascript:alert(1)', 'data:text/html,<b>x</b>', 'app://evil/x', 'app://tinker.evil.com/', 'not a url', 'blob:app://tinker/1', 'ftp://x']) {
      expect(decideNavigation(u).action, u).toBe('deny')
    }
  })
  test('only clipboard and the microphone are allowed, only for the app page', () => {
    expect(isPermissionAllowed('media', 'app://tinker/editor')).toBe(true)
    expect(isPermissionAllowed('clipboard-read', 'app://tinker/editor')).toBe(true)
    expect(isPermissionAllowed('media', 'https://evil.example/')).toBe(false)
    for (const p of ['geolocation', 'notifications', 'midi', 'openExternal', 'fullscreen', 'hid', 'usb']) expect(isPermissionAllowed(p, 'app://tinker/editor'), p).toBe(false)
  })
  test('the window is locked down', () => {
    expect(WEB_PREFERENCES).toMatchObject({ contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, webviewTag: false, allowRunningInsecureContent: false })
  })
  test('the CSP allows no remote origin and no eval', () => {
    expect(APP_CSP).toContain("default-src 'self'")
    expect(APP_CSP).toContain("object-src 'none'")
    expect(APP_CSP).toContain("frame-ancestors 'none'")
    expect(APP_CSP).not.toMatch(/https?:|\*|'unsafe-eval'/)
    expect(APP_CSP).toContain("script-src 'self' 'wasm-unsafe-eval'")
  })
})

describe('IPC schemas', () => {
  test('server URLs: https (or loopback http), origin only, no credentials', () => {
    expect(ServerUrlSchema.parse('https://notes.example.com/')).toBe('https://notes.example.com')
    expect(ServerUrlSchema.parse(' https://notes.example.com:8443/x?y=1 ')).toBe('https://notes.example.com:8443')
    expect(ServerUrlSchema.parse('http://localhost:3097')).toBe('http://localhost:3097')
    for (const bad of ['http://notes.example.com', 'ftp://x', 'notes.example.com', 'https://u:p@notes.example.com', '', 'javascript:alert(1)', 'file:///etc/passwd']) {
      expect(ServerUrlSchema.safeParse(bad).success, bad).toBe(false)
    }
  })
  test('settings patches reject unknown keys', () => {
    expect(SettingsPatchSchema.safeParse({ serverUrl: '' }).success).toBe(true)
    expect(SettingsPatchSchema.safeParse({ serverUrl: 'https://a.example', extra: 1 }).success).toBe(false)
    expect(SettingsPatchSchema.safeParse({ serverUrl: 5 }).success).toBe(false)
  })
  test('open-external accepts only https', () => {
    expect(OpenExternalSchema.safeParse({ url: 'https://example.com' }).success).toBe(true)
    for (const u of ['http://example.com', 'file:///c:/Windows/System32/calc.exe', 'javascript:1', 'mailto:a@b.c', 'x']) expect(OpenExternalSchema.safeParse({ url: u }).success, u).toBe(false)
  })
  test('only the app origin is a trusted IPC sender', () => {
    expect(isTrustedSender('app://tinker/editor')).toBe(true)
    for (const u of ['https://evil.example/', 'app://other/', 'about:blank', '', undefined, null, 'blob:app://tinker/1']) expect(isTrustedSender(u as string), String(u)).toBe(false)
  })
})

describe('cookie jar and proxy', () => {
  test('stores, sends, expires and deletes cookies', () => {
    const j = new CookieJar()
    j.store(['a=1; Path=/; HttpOnly', 'b=2; Max-Age=60', 'c=3'], 1000)
    expect(j.header(1000)).toBe('a=1; b=2; c=3')
    expect(j.header(1000 + 61_000)).toBe('a=1; c=3')
    j.store(['a=; Max-Age=0'], 5000)
    expect(j.has('a')).toBe(false)
    expect(CookieJar.deserialize(j.serialize()).has('c')).toBe(true)
    expect(CookieJar.deserialize('not json').header()).toBe('')
  })

  test('the proxy forwards to the configured server, owns the cookie, and keeps urls inside the app', async () => {
    const seen: { url: string; headers: Headers; body?: string }[] = []
    const jar = new CookieJar()
    const fakeFetch = (async (input: string, init: RequestInit) => {
      seen.push({ url: input, headers: new Headers(init.headers), body: init.body ? new TextDecoder().decode(init.body as ArrayBuffer) : undefined })
      if (input.includes('/api/auth/callback/credentials')) {
        const h = new Headers({ 'content-type': 'application/json', 'strict-transport-security': 'max-age=1' })
        h.append('set-cookie', 'next-auth.session-token=SECRET; Path=/; HttpOnly')
        return new Response(JSON.stringify({ url: 'https://srv.example/editor' }), { headers: h })
      }
      return new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const proxy = createProxy({ fetch: fakeFetch, jar, serverOrigin: () => 'https://srv.example' })

    const login = await proxy(new Request('app://tinker/api/auth/callback/credentials?x=1', { method: 'POST', body: 'a=b', headers: { cookie: 'renderer=should-not-pass', origin: 'app://tinker', 'x-keep': '1' } }))
    expect(seen[0].url).toBe('https://srv.example/api/auth/callback/credentials?x=1')
    expect(seen[0].headers.get('origin')).toBe('https://srv.example')
    expect(seen[0].headers.get('cookie')).toBeNull()
    expect(seen[0].headers.get('x-keep')).toBe('1')
    expect(seen[0].body).toBe('a=b')
    expect(login.headers.get('set-cookie')).toBeNull()
    expect(login.headers.get('strict-transport-security')).toBeNull()
    expect(await login.json()).toEqual({ url: 'app://tinker/editor' })
    expect(jar.has('next-auth.session-token')).toBe(true)

    await proxy(new Request('app://tinker/api/files'))
    expect(seen[1].headers.get('cookie')).toBe('next-auth.session-token=SECRET')
  })

  test('no server configured, or an unreachable one, gives a clean JSON error', async () => {
    const none = createProxy({ fetch: (() => { throw new Error('no') }) as never, jar: new CookieJar(), serverOrigin: () => '' })
    expect((await none(new Request('app://tinker/api/files'))).status).toBe(503)
    const down = createProxy({ fetch: (async () => { throw new TypeError('fail') }) as never, jar: new CookieJar(), serverOrigin: () => 'https://x.example' })
    const r = await down(new Request('app://tinker/api/files'))
    expect(r.status).toBe(502)
    expect(await r.json()).toEqual({ error: 'server-unreachable' })
  })

  test('only /api is proxied; a redirect Location is rewritten', () => {
    expect(isProxiedPath('/api/files')).toBe(true)
    expect(isProxiedPath('/apiary')).toBe(false)
    expect(isProxiedPath('/editor')).toBe(false)
    expect(rewriteOrigin('Location: https://srv.example/x', 'https://srv.example')).toBe('Location: app://tinker/x')
  })
})

describe('settings, window state, logs, menu', () => {
  test('settings persist, validate, and survive a corrupt file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-desktop-'))
    const file = path.join(dir, 'settings.json')
    const s = new SettingsStore(file)
    expect(s.get().serverUrl).toBe('')
    s.set({ serverUrl: 'https://notes.example.com/ignored' })
    expect(new SettingsStore(file).get().serverUrl).toBe('https://notes.example.com')
    expect(() => s.set({ serverUrl: 'http://remote.example' })).toThrow()
    expect(s.get().serverUrl).toBe('https://notes.example.com')
    fs.writeFileSync(file, '{ nope')
    expect(new SettingsStore(file).get().serverUrl).toBe('')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  test('saved window bounds are used only when still on a display', () => {
    const displays = [{ x: 0, y: 0, width: 1920, height: 1080 }]
    expect(sanitizeBounds({ x: 100, y: 80, width: 1000, height: 700 }, displays)).toMatchObject({ x: 100, y: 80, width: 1000, height: 700 })
    const gone = sanitizeBounds({ x: 3000, y: 100, width: 1000, height: 700 }, displays)
    expect(gone.x).toBeUndefined()
    expect(gone.width).toBe(1000)
    expect(sanitizeBounds({ width: 10, height: 10 }, displays)).toMatchObject({ width: 640, height: 420 })
    expect(sanitizeBounds(null, displays)).toMatchObject({ width: 1280, height: 820 })
    expect(sanitizeBounds({ x: 0, y: 0, width: 800, height: 600, maximized: true }, displays).maximized).toBe(true)
  })

  test('logs redact credentials and rotate by size', () => {
    expect(scrub('key tnk_abc123-_XYZ here')).not.toContain('tnk_abc123')
    expect(scrub('Authorization: Bearer abc.def.ghi')).not.toContain('abc.def')
    expect(scrub('cookie: next-auth.session-token=ZZZ')).not.toContain('ZZZ')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-log-'))
    const log = new Logger(dir)
    const big = 'x'.repeat(10_000)
    for (let i = 0; i < 120; i++) log.info(big)
    const files = fs.readdirSync(dir).sort()
    expect(files).toContain('main.log')
    expect(files.some((f) => f.startsWith('main.log.'))).toBe(true)
    expect(files.length).toBeLessThanOrEqual(4)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  test('the menu carries no accelerator that would duplicate a page shortcut', () => {
    const t = buildMenuTemplate({ command() {}, checkForUpdates() {}, connectToServer() {}, openExternal() {}, isMac: false, devTools: true })
    // An accelerator may be shown (the Terminal menu's Ctrl+`) but never registered: the page handles those keys.
    const items: Record<string, unknown>[] = []
    const walk = (list: unknown[]) => list.forEach((i) => { const it = i as Record<string, unknown>; items.push(it); if (Array.isArray(it.submenu)) walk(it.submenu) })
    walk(t)
    const registered = items.filter((i) => i.accelerator && i.registerAccelerator !== false).map((i) => i.label)
    expect(registered).toEqual([])
    expect(t.map((m) => m.label ?? m.role)).toEqual(['File', 'editMenu', 'View', 'Terminal', 'windowMenu', 'help'])
  })
})

import crypto from 'node:crypto'
import { encodeTinkerToken } from '../../../connected-lib/src/api'
import { credentialFromToken } from './bearer'
import { CredentialStore, type Cipher } from './credentials'

// A reversible stand-in for safeStorage: not secure, only readable by this test's `decrypt`.
const fakeCipher = (available = true): Cipher => ({
  available: () => available,
  encrypt: (p) => Buffer.from(p, 'utf8').reverse(),
  decrypt: (b) => Buffer.from(b).reverse().toString('utf8'),
})

function makeToken(email = 'a@example.test') {
  const seed = crypto.randomBytes(32)
  return { seed, token: encodeTinkerToken({ apiUrl: 'https://srv.example', email, keyId: 'k1', seed }) }
}

describe('API credential (browser sign-in)', () => {
  test('assertions are EdDSA JWTs for the right subject, valid 120 s, verifiable with the public key', () => {
    const { seed, token } = makeToken()
    const cred = credentialFromToken(token)
    const [h, p, sig] = cred.assertion().split('.')
    const header = JSON.parse(Buffer.from(h, 'base64url').toString())
    const payload = JSON.parse(Buffer.from(p, 'base64url').toString())
    expect(header).toEqual({ alg: 'EdDSA', typ: 'JWT', kid: 'k1' })
    expect(payload.sub).toBe('a@example.test')
    expect(payload.aud).toBe('tinkernote')
    expect(payload.exp - payload.iat).toBe(120)
    const pub = crypto.createPublicKey(crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8' }))
    expect(crypto.verify(null, Buffer.from(`${h}.${p}`), pub, Buffer.from(sig, 'base64url'))).toBe(true)
  })
  test('a malformed token is rejected', () => {
    expect(() => credentialFromToken('nope')).toThrow()
    expect(() => credentialFromToken('tnk_AAAA')).toThrow()
  })

  test('the proxy signs with the credential, ignores the cookie jar, and answers session endpoints itself', async () => {
    const { token } = makeToken()
    const cred = credentialFromToken(token)
    const seen: Request[] = []
    const jar = new CookieJar()
    jar.store(['next-auth.session-token=SECRET; Path=/'])
    const proxy = createProxy({
      fetch: (async (u: string, init: RequestInit) => { seen.push(new Request(u, init)); return new Response('{}', { headers: { 'set-cookie': 'x=1; Path=/' } }) }) as never,
      jar,
      serverOrigin: () => 'https://srv.example',
      credential: () => cred,
    })
    const res = await proxy(new Request('app://tinker/api/files'))
    expect(res.status).toBe(200)
    expect(seen[0].headers.get('authorization')).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/)
    expect(seen[0].headers.get('cookie')).toBeNull()
    expect(jar.header()).not.toContain('x=1') // credential sessions never collect cookies
    const session = await (await proxy(new Request('app://tinker/api/auth/session'))).json()
    expect(session.user.email).toBe('a@example.test')
    expect(seen).toHaveLength(1) // the session endpoint never reached the server
    expect((await (await proxy(new Request('app://tinker/api/auth/guard?path=/editor'))).json()).redirect).toBeNull()
  })

  test('signing out through the proxy reports a server failure instead of pretending', async () => {
    const { token } = makeToken()
    const proxy = createProxy({ fetch: (async () => new Response('')) as never, jar: new CookieJar(), serverOrigin: () => 'https://srv.example', credential: () => credentialFromToken(token), signOut: async () => false })
    const res = await proxy(new Request('app://tinker/api/auth/signout', { method: 'POST' }))
    expect(res.status).toBe(502)
  })
})

describe('credential store', () => {
  const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tn-cred-'))

  test('secrets are encrypted at rest, survive a restart, and are per server', () => {
    const file = path.join(dir(), 'credentials.bin')
    const a = new CredentialStore(file, fakeCipher())
    a.setToken('https://srv.example', 'tnk_SECRETVALUE')
    a.jar.store(['next-auth.session-token=COOKIEVALUE; Path=/'])
    a.persistJar()
    const raw = fs.readFileSync(file, 'latin1')
    expect(raw).not.toContain('tnk_SECRETVALUE')
    expect(raw).not.toContain('COOKIEVALUE')
    const b = new CredentialStore(file, fakeCipher())
    expect(b.token('https://srv.example')).toBe('tnk_SECRETVALUE')
    expect(b.token('https://other.example')).toBeNull()
    expect(b.jar.header()).toContain('COOKIEVALUE')
    b.clearAll()
    expect(new CredentialStore(file, fakeCipher()).token('https://srv.example')).toBeNull()
    expect(fs.existsSync(file)).toBe(false)
  })

  test('without an OS keychain nothing is written to disk', () => {
    const file = path.join(dir(), 'credentials.bin')
    const s = new CredentialStore(file, fakeCipher(false))
    s.setToken('https://srv.example', 'tnk_X')
    expect(s.token('https://srv.example')).toBe('tnk_X') // this run only
    expect(s.persistent).toBe(false)
    expect(fs.existsSync(file)).toBe(false)
  })

  test('a corrupt or foreign file starts signed out instead of throwing', () => {
    const file = path.join(dir(), 'credentials.bin')
    fs.writeFileSync(file, 'garbage')
    expect(new CredentialStore(file, fakeCipher()).token('https://srv.example')).toBeNull()
  })
})

import { checkServerCompat, describeCompat } from './compat'

describe('server compatibility', () => {
  const cred = credentialFromToken(makeToken().token)
  const reply = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch

  test('a current server reports nothing missing', async () => {
    const c = await checkServerCompat(reply({ version: '0.14.0', features: ['e2ee-v1', 'server-hono'] }), 'https://s', cred)
    expect(c).toEqual({ version: '0.14.0', missing: [], unknown: false })
    expect(describeCompat(c)).toBeNull()
  })
  test('an older server (no features list, or only e2ee) is described, not refused', async () => {
    const old = await checkServerCompat(reply({ version: '0.9.0' }), 'https://s', cred)
    expect(old.missing.map((m) => m.feature).sort()).toEqual(['e2ee-v1', 'server-hono'])
    expect(describeCompat(old)).toContain('0.9.0')
    const half = await checkServerCompat(reply({ version: '0.12.0', features: ['e2ee-v1'] }), 'https://s', cred)
    expect(half.missing.map((m) => m.feature)).toEqual(['server-hono'])
  })
  test('junk in the response never throws; an unreachable or refusing server is "unknown", not "too old"', async () => {
    expect((await checkServerCompat(reply({ features: 'nope', version: 7 }), 'https://s', cred)).version).toBeUndefined()
    expect((await checkServerCompat(reply({}, 401), 'https://s', cred)).unknown).toBe(true)
    expect((await checkServerCompat((async () => { throw new TypeError('offline') }) as never, 'https://s', cred))).toEqual({ missing: [], unknown: true })
  })
})

import { parseCliFlags, withoutAppFlags } from './cliFlags'
import { chooseStartFolder, ensureStartFolder } from './local/startFolder'
import { DEFAULT_SERVER_URL, NotesDirSchema } from '../shared/ipc'

describe('command-line options', () => {
  test('--server, --notes-dir (both spellings) and --local are ours; everything else is left alone', () => {
    const r = parseCliFlags(['--server', 'https://notes.home.test', '--notes-dir=D:\\Notes', '--local', 'a.md', '--inspect=9229'])
    expect(r.flags).toEqual({ server: 'https://notes.home.test', notesDir: 'D:\\Notes', local: true })
    expect(r.rest).toEqual(['a.md', '--inspect=9229'])
    expect(parseCliFlags([]).flags).toEqual({ local: false })
  })
  test('a flag without a value does not swallow the next flag or file', () => {
    expect(parseCliFlags(['--server', '--local']).flags).toEqual({ local: true })
    expect(parseCliFlags(['--notes-dir']).flags).toEqual({ local: false })
  })
  test("a flag's value is never mistaken for a file to open", () => {
    expect(withoutAppFlags(['app.exe', '--notes-dir', 'C:\\Notes', 'b.md'], true)).toEqual(['app.exe', 'b.md'])
    expect(withoutAppFlags(['electron', '.', '--server=https://x.test', 'b.md'], false)).toEqual(['electron', '.', 'b.md'])
  })
})

describe('settings defaults', () => {
  test('a fresh store connects nowhere, offers tinkernote.in, and uses the default notes folder', () => {
    const s = new SettingsStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tn-set-')), 'settings.json'))
    expect(s.get()).toEqual({ serverUrl: '', defaultServerUrl: DEFAULT_SERVER_URL, notesDir: '', terminalTrusted: false })
    expect(DEFAULT_SERVER_URL).toBe('https://tinkernote.in')
  })
  test('the default server and notes folder can be changed, are validated, and an old settings file still loads', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-set-'))
    const file = path.join(dir, 'settings.json')
    fs.writeFileSync(file, JSON.stringify({ serverUrl: 'https://old.example.com' })) // written by the previous version
    const s = new SettingsStore(file)
    expect(s.get().serverUrl).toBe('https://old.example.com')
    expect(s.get().defaultServerUrl).toBe(DEFAULT_SERVER_URL)
    s.set({ defaultServerUrl: 'http://localhost:3000/', notesDir: 'D:\\Notes' })
    expect(new SettingsStore(file).get()).toMatchObject({ defaultServerUrl: 'http://localhost:3000', notesDir: 'D:\\Notes' })
    expect(() => s.set({ defaultServerUrl: 'http://evil.example.com' })).toThrow()
    expect(() => s.set({ notesDir: 'relative/dir' })).toThrow()
    expect(NotesDirSchema.safeParse('\\\\server\\share').success).toBe(false)
    expect(NotesDirSchema.safeParse('/home/me/notes').success).toBe(true)
    expect(NotesDirSchema.safeParse('').success).toBe(true)
  })
})

describe('terminal trust', () => {
  const store = () => new SettingsStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tn-trust-')), 'settings.json'))
  test('only the main process can grant it: the page-facing patch refuses true and can only revoke', () => {
    const s = store()
    expect(() => s.set({ terminalTrusted: true } as never)).toThrow()
    expect(s.get().terminalTrusted).toBe(false)
    s.trustTerminal()
    expect(s.get().terminalTrusted).toBe(true)
    s.set({ terminalTrusted: false })
    expect(s.get().terminalTrusted).toBe(false)
  })
  test('it survives a restart, and other settings changes leave it alone', () => {
    const s = store()
    s.trustTerminal()
    s.set({ notesDir: 'D:\\Notes' })
    expect(s.get().terminalTrusted).toBe(true)
  })
})

describe('where the app opens by default', () => {
  const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tn-start-'))
  test('the last folder that still exists wins; files and vanished folders are skipped', () => {
    const alive = tmpDir()
    const recents = [
      { kind: 'file' as const, path: path.join(alive, 'x.md'), openedAt: 4 },
      { kind: 'folder' as const, path: path.join(alive, 'gone'), openedAt: 3 },
      { kind: 'folder' as const, path: alive, openedAt: 2 },
    ]
    expect(chooseStartFolder(recents, '/default')).toBe(alive)
    expect(chooseStartFolder([], '/default')).toBe('/default')
    expect(chooseStartFolder(recents.slice(0, 2), '/default')).toBe('/default')
  })
  test('a new default folder gets a Welcome note; a folder with notes is left alone', () => {
    const fresh = path.join(tmpDir(), 'Tinker Notes')
    ensureStartFolder(fresh)
    expect(fs.readdirSync(fresh)).toEqual(['Welcome.md'])
    fs.rmSync(path.join(fresh, 'Welcome.md'))
    fs.writeFileSync(path.join(fresh, 'mine.md'), 'mine')
    ensureStartFolder(fresh)
    expect(fs.readdirSync(fresh)).toEqual(['mine.md'])
    const hiddenOnly = tmpDir()
    fs.writeFileSync(path.join(hiddenOnly, '.DS_Store'), '')
    ensureStartFolder(hiddenOnly)
    expect(fs.readdirSync(hiddenOnly).sort()).toEqual(['.DS_Store', 'Welcome.md'])
  })
})

import { createConsent } from './consent'

describe('terminal consent', () => {
  test('one question is shared by concurrent requests, and a yes is remembered', async () => {
    let asked = 0
    const c = createConsent(async () => {
      asked++
      return true
    })
    const [a, b] = await Promise.all([c.ask(), c.ask()])
    expect([a, b, await c.ask()]).toEqual([true, true, true])
    expect(asked).toBe(1)
  })

  test('a no is forgotten, so the next attempt asks again', async () => {
    const answers = [false, true]
    let asked = 0
    const c = createConsent(async () => answers[asked++])
    expect(await c.ask()).toBe(false)
    expect(await c.ask()).toBe(true)
    expect(asked).toBe(2)
  })

  test('a navigation resets a yes', async () => {
    let asked = 0
    const c = createConsent(async () => {
      asked++
      return true
    })
    await c.ask()
    c.reset()
    await c.ask()
    expect(asked).toBe(2)
  })

  test('a dialog that throws counts as no', async () => {
    const c = createConsent(async () => {
      throw new Error('no window')
    })
    expect(await c.ask()).toBe(false)
  })
})
