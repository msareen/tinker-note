/**
 * Security-hardening Phase 5: desktop hardening (D-02, D-03).
 * See feature/security-hardening/phase-5-desktop-hardening.md. The fuses (D-01) are asserted on the real
 * binary by e2e/fuses.mjs, not here.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Grants } from './local/grants'
import { LocalFs } from './local/localFs'
import { buildMenuTemplate } from './menu'
import { createProxy } from './proxy'
import { CookieJar } from './cookieJar'
import { APP_CSP, decideNavigation, withSecurityHeaders } from './security'
import { serverChangeNeedsConfirmation } from './serverChange'
import { cleanEnv, findWindowsTerminalAlias, openSystemTerminal, windowsShellPath } from './local/systemTerminal'
import type { Logger } from './logger'

const logger = { info() {}, warn() {}, error() {} } as unknown as Logger

describe('D-03: DevTools are not in a release', () => {
  const flat = (devTools: boolean) => {
    const out: string[] = []
    const walk = (l: unknown[]) => l.forEach((i) => { const it = i as Record<string, unknown>; out.push(String(it.role ?? it.label)); if (Array.isArray(it.submenu)) walk(it.submenu) })
    walk(buildMenuTemplate({ command() {}, checkForUpdates() {}, connectToServer() {}, openExternal() {}, isMac: false, devTools }))
    return out
  }
  test('D-03: the packaged menu has neither toggleDevTools nor forceReload', () => {
    const roles = flat(false)
    expect(roles).not.toContain('toggleDevTools')
    expect(roles).not.toContain('forceReload')
    expect(roles).toContain('reload')
  })
  test('D-03: the development menu keeps them', () => {
    expect(flat(true)).toEqual(expect.arrayContaining(['toggleDevTools', 'forceReload']))
  })
})

describe('D-03: the window never navigates to the API', () => {
  test('D-03: app://tinker/api/* is refused as a top-level navigation; app pages still load', () => {
    expect(decideNavigation('app://tinker/api/media?path=x.html')).toEqual({ action: 'deny' })
    expect(decideNavigation('app://tinker/api')).toEqual({ action: 'deny' })
    expect(decideNavigation('app://tinker/editor')).toEqual({ action: 'allow' })
    expect(decideNavigation('app://tinker/apiary')).toEqual({ action: 'allow' })
  })
})

describe('D-03: server address changes need a native confirmation', () => {
  test('D-03: only a change to a different non-empty server asks', () => {
    expect(serverChangeNeedsConfirmation('', 'https://evil.example')).toBe(true)
    expect(serverChangeNeedsConfirmation('https://a.example', 'https://b.example')).toBe(true)
    expect(serverChangeNeedsConfirmation('https://a.example', 'https://a.example')).toBe(false)
    expect(serverChangeNeedsConfirmation('https://a.example', '')).toBe(false) // disconnecting
    expect(serverChangeNeedsConfirmation('https://a.example', undefined)).toBe(false) // patch without it
  })
})

describe('D-03: proxied responses are wrapped like the app\'s own files', () => {
  test('D-03: the proxy output can be given the CSP and nosniff headers without losing the body', async () => {
    const proxy = createProxy({
      fetch: (async () => new Response('<script>alert(1)</script>', { headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch,
      jar: new CookieJar(),
      serverOrigin: () => 'https://server.example',
    })
    const res = withSecurityHeaders(await proxy(new Request('app://tinker/api/media?path=x')))
    expect(await res.text()).toContain('alert(1)')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-security-policy')).toBe(APP_CSP)
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
  })
})

describe('D-02: the system terminal launcher', () => {
  const env = { SystemRoot: 'C:\\Windows', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local', ProgramFiles: 'C:\\Program Files', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--require x', TINKER_E2E: '1', PATH: 'C:\\evil;C:\\Windows' } as NodeJS.ProcessEnv

  function recorder() {
    const calls: { cmd: string; args: string[]; cwd?: string | URL; env?: NodeJS.ProcessEnv }[] = []
    const spawn = (cmd: string, args: string[], opts: { cwd?: string | URL; env?: NodeJS.ProcessEnv }) => {
      calls.push({ cmd, args, cwd: opts.cwd, env: opts.env })
      const handlers: Record<string, () => void> = {}
      queueMicrotask(() => handlers.spawn?.())
      return { once: (e: string, f: () => void) => void (handlers[e] = f), unref() {} }
    }
    return { calls, spawn: spawn as never }
  }

  test('D-02: Windows shells are absolute System32 paths, whatever is in the folder or on PATH', () => {
    expect(windowsShellPath('cmd.exe', env)).toBe('C:\\Windows\\System32\\cmd.exe')
    expect(windowsShellPath('powershell.exe', env)).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
  })

  test('D-02: with a planted cmd.exe in the notes folder, the real one is started and the folder is only the working directory', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-planted-'))
    fs.writeFileSync(path.join(dir, 'cmd.exe'), 'MZ planted')
    fs.writeFileSync(path.join(dir, 'powershell.exe'), 'MZ planted')
    const r = recorder()
    try {
      const ok = await openSystemTerminal(dir, logger, { platform: 'win32', env, spawn: r.spawn, findWindowsTerminal: async () => null })
      expect(ok).toBe(true)
      expect(r.calls.length).toBe(1)
      const call = r.calls[0]
      expect(path.win32.isAbsolute(call.cmd)).toBe(true)
      expect(call.cmd.toLowerCase().startsWith('c:\\windows\\system32\\')).toBe(true)
      expect(call.cmd.startsWith(dir)).toBe(false)
      expect(call.args).toEqual(['-NoExit']) // no folder on a command line
      expect(call.cwd).toBe(dir)
      expect(call.env!.NoDefaultCurrentDirectoryInExePath).toBe('1')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test('D-02: a folder name full of shell syntax never reaches a command string', async () => {
    const nasty = 'C:\\notes\\a & calc.exe; "quoted" %PATH% ^ !x!'
    const r = recorder()
    await openSystemTerminal(nasty, logger, { platform: 'win32', env, spawn: r.spawn, findWindowsTerminal: async () => null })
    expect(r.calls.flatMap((c) => c.args).some((a) => a.includes('calc'))).toBe(false)
    expect(r.calls[0].cwd).toBe(nasty)
  })

  test('D-02: Windows Terminal gets the folder as one separate argument, with ; escaped', async () => {
    const r = recorder()
    await openSystemTerminal('C:\\a;b', logger, { platform: 'win32', env, spawn: r.spawn, findWindowsTerminal: async () => 'C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe' })
    expect(r.calls[0].cmd).toBe('C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe')
    expect(r.calls[0].args).toEqual(['-d', 'C:\\a\;b'])
  })

  test('D-02: the child never inherits Electron, test or Node-injection variables', () => {
    const e = cleanEnv(env)
    expect(e.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(e.NODE_OPTIONS).toBeUndefined()
    expect(e.TINKER_E2E).toBeUndefined()
    expect(e.PATH).toBe(env.PATH)
    expect(e.NoDefaultCurrentDirectoryInExePath).toBe('1')
  })

  test('D-02: falls through to cmd when PowerShell cannot start', async () => {
    const tried: string[] = []
    const spawn = ((cmd: string) => {
      tried.push(cmd)
      const h: Record<string, () => void> = {}
      queueMicrotask(() => (cmd.toLowerCase().includes('powershell') ? h.error?.() : h.spawn?.()))
      return { once: (e: string, f: () => void) => void (h[e] = f), unref() {} }
    }) as never
    expect(await openSystemTerminal('C:\\x', logger, { platform: 'win32', env, spawn, findWindowsTerminal: async () => null })).toBe(true)
    expect(tried.map((t) => t.toLowerCase().split('\\').pop())).toEqual(['powershell.exe', 'cmd.exe'])
  })

  test('D-02: the wt alias lookup only runs where on Windows (elsewhere it simply finds nothing)', async () => {
    if (process.platform !== 'win32') expect(await findWindowsTerminalAlias({ SystemRoot: '/nonexistent' })).toBeNull()
  })
})

describe('D-03: Local-mode writes', () => {
  let tmp: string
  let ws: string
  const trashed: string[] = []
  const make = (opts: { onlyFile?: string } = {}) => {
    const grants = new Grants()
    grants.add(ws)
    let ordering: Record<string, string[]> = {}
    return new LocalFs({ root: fs.realpathSync(ws), ...opts }, { grants, trash: async (p) => void trashed.push(p), state: { ordering: () => ordering, setOrdering: (o) => { ordering = o } } })
  }
  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-p5-'))
    ws = path.join(tmp, 'notes')
    fs.mkdirSync(path.join(ws, '.git', 'hooks'), { recursive: true })
    fs.mkdirSync(path.join(ws, 'folder.v1'))
    fs.writeFileSync(path.join(ws, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\n')
    fs.writeFileSync(path.join(ws, '.git', 'config'), '[core]\n')
    fs.writeFileSync(path.join(ws, 'a.md'), 'a')
    fs.writeFileSync(path.join(ws, 'tool.sh'), 'echo')
    fs.writeFileSync(path.join(ws, '.dotfile.txt'), 'dot')
  })
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

  test('D-03: create, update and rename refuse a hidden segment such as .git/hooks', () => {
    const l = make()
    expect(l.create('.git/hooks/post-merge.md', 'x')).toMatchObject({ ok: false, code: 'forbidden' })
    expect(l.update('.git/hooks/pre-commit', 'pwned')).toMatchObject({ ok: false, code: 'forbidden' })
    expect(l.update('.git/config', 'pwned')).toMatchObject({ ok: false, code: 'forbidden' })
    expect(l.rename('a.md', '.git/hooks/a.md')).toMatchObject({ ok: false, code: 'forbidden' })
    expect(l.rename('a.md', '.hidden.md')).toMatchObject({ ok: false, code: 'forbidden' })
    expect(fs.readFileSync(path.join(ws, '.git', 'hooks', 'pre-commit'), 'utf8')).toBe('#!/bin/sh\n')
    expect(fs.existsSync(path.join(ws, 'a.md'))).toBe(true)
  })

  test('D-03: copying into a hidden folder is refused', () => {
    expect(make().copy([{ path: 'a.md', type: 'file' }], '.git/hooks')).toMatchObject({ ok: false, code: 'forbidden' })
  })

  test('D-03: a note cannot be renamed into a script or shortcut, but keeps working as before', () => {
    const l = make()
    expect(l.rename('a.md', 'a.bat')).toMatchObject({ ok: false, code: 'invalid' })
    expect(l.rename('a.md', 'a.lnk')).toMatchObject({ ok: false, code: 'invalid' })
    expect(l.rename('tool.sh', 'tool2.sh')).toMatchObject({ ok: true }) // a file keeps its own extension
    expect(l.rename('tool2.sh', 'tool.sh')).toMatchObject({ ok: true })
    expect(l.rename('tool.sh', 'tool.md')).toMatchObject({ ok: true }) // to a note name
    expect(l.rename('tool.md', 'tool.sh')).toMatchObject({ ok: false, code: 'invalid' })
    expect(l.rename('tool.md', 'tool-renamed.md')).toMatchObject({ ok: true })
  })

  test('D-03: renaming a folder whose name contains a dot is not mistaken for an extension change', () => {
    expect(make().rename('folder.v1', 'folder.v2')).toMatchObject({ ok: true })
  })

  test('D-03: an ordinary note still saves and creates', () => {
    const l = make()
    expect(l.update('a.md', 'a2')).toMatchObject({ ok: true })
    expect(l.create('new-note.md', 'x')).toMatchObject({ ok: true })
  })

  test('D-03: single-file mode still edits the one file the user opened, even a dotfile or .txt', () => {
    expect(make({ onlyFile: '.dotfile.txt' }).update('.dotfile.txt', 'edited')).toMatchObject({ ok: true })
    expect(fs.readFileSync(path.join(ws, '.dotfile.txt'), 'utf8')).toBe('edited')
  })
})
