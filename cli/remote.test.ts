import { afterAll, describe, expect, test } from 'bun:test'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { agentSpecs, installAgent, remoteEntry, upsertTomlServer, type InstallEnv } from './install'
import { launchdPlist, serviceArgs, systemdUnit } from './mcp/service'
import { createMcpHttpHandler, RemoteCredentialError, sessionForToken } from './mcp/http'
import { encodeTinkerToken } from '../connected-lib/src/api'

const remote = { url: 'https://notes.example.com/mcp', token: 'tnk_remote' }
const auth = { Authorization: 'Bearer tnk_remote' }

describe('install --remote', () => {
  test('each agent gets its own HTTP config shape', () => {
    expect(remoteEntry('claude-code', remote)).toEqual({ type: 'http', url: remote.url, headers: auth })
    expect(remoteEntry('cursor', remote)).toEqual({ url: remote.url, headers: auth })
    expect(remoteEntry('gemini', remote)).toEqual({ httpUrl: remote.url, headers: auth })
    expect(remoteEntry('claude-desktop', remote)).toBeNull()
  })

  test('Codex gets url + http_headers in TOML, replacing a stdio entry', () => {
    const stdio = upsertTomlServer(null, 'tinkernote', { command: 'node', args: ['cli.js', 'mcp'] }, false).text
    const r = upsertTomlServer(stdio, 'tinkernote', { url: remote.url, headers: auth }, true)
    expect(r.status).toBe('updated')
    expect(r.text).toContain('url = "https://notes.example.com/mcp"')
    expect(r.text).toContain('http_headers = { "Authorization" = "Bearer tnk_remote" }')
    expect(r.text).not.toContain('command =')
  })

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-remote-install-'))
  afterAll(() => fs.rmSync(home, { recursive: true, force: true }))
  const env: InstallEnv = { home, platform: 'linux', env: {}, onPath: () => false } as unknown as InstallEnv

  test('writes the remote entry into Cursor’s config file; Claude Desktop is reported, not written', () => {
    const specs = agentSpecs(env)
    const launch = { command: 'node', args: ['cli.js', 'mcp'], viaNpx: false }
    const common = { launch, remote, skillContent: '', force: true, dryRun: false, mcp: true, skill: false }
    const [cursor] = installAgent(specs.cursor, common)
    expect(cursor.status).toBe('added')
    expect(JSON.parse(fs.readFileSync(specs.cursor.configFile, 'utf-8')).mcpServers.tinkernote).toEqual({ url: remote.url, headers: auth })
    const [desktop] = installAgent(specs['claude-desktop'], common)
    expect(desktop.status).toBe('error')
    expect(fs.existsSync(specs['claude-desktop'].configFile)).toBe(false)
  })
})

describe('mcp service definitions', () => {
  const spec = { runtime: '/usr/bin/node', script: '/opt/tn/dist/tinker-note-cli.js', host: '127.0.0.1', port: 3100, appUrl: 'http://127.0.0.1:3000' }
  test('run the absolute runtime and bundle with --http', () => {
    expect(serviceArgs(spec)).toEqual(['/opt/tn/dist/tinker-note-cli.js', 'mcp', '--http', '--host', '127.0.0.1', '--port', '3100', '--app-url', 'http://127.0.0.1:3000'])
    expect(systemdUnit(spec)).toContain('ExecStart=/usr/bin/node /opt/tn/dist/tinker-note-cli.js mcp --http --host 127.0.0.1 --port 3100')
    expect(systemdUnit(spec)).toContain('Restart=on-failure')
    const plist = launchdPlist({ ...spec, script: '/Users/a b/cli.js' })
    expect(plist).toContain('<string>/Users/a b/cli.js</string>')
    expect(plist).toContain('<key>KeepAlive</key><true/>')
  })
  test('systemd quotes paths with spaces', () => {
    expect(systemdUnit({ ...spec, script: '/opt/my tn/cli.js' })).toContain('"/opt/my tn/cli.js"')
  })
})

describe('mcp --http credentials', () => {
  const base = { apiUrl: 'https://public.example.com', email: 'a@b.c', keyId: 'k1', seed: crypto.randomBytes(32) }

  test('a remote key (no X25519 part) is accepted and pointed at --app-url', () => {
    const s = sessionForToken(encodeTinkerToken(base), 'http://127.0.0.1:3000/')
    expect(s.client.config.apiUrl).toBe('http://127.0.0.1:3000')
    expect(s.client.config.email).toBe('a@b.c')
    // Marks every request, so the app accepts only a remote-mcp key here.
    expect(s.client.config.remoteMcp).toBe(true)
  })

  test('a key that can open an end-to-end vault is refused', () => {
    const token = encodeTinkerToken({ ...base, x25519PrivateKey: crypto.randomBytes(32) })
    expect(() => sessionForToken(token, 'http://127.0.0.1:3000')).toThrow(RemoteCredentialError)
  })

  test('an OAuth access token past its stated expiry is refused as a 401 invalid_token', async () => {
    const withExp = (exp: number) => {
      const t = encodeTinkerToken(base)
      const payload = JSON.parse(Buffer.from(t.slice(4), 'base64url').toString('utf-8'))
      return 'tnk_' + Buffer.from(JSON.stringify({ ...payload, exp }), 'utf-8').toString('base64url')
    }
    expect(() => sessionForToken(withExp(Math.floor(Date.now() / 1000) - 5), 'http://127.0.0.1:3000')).toThrow(RemoteCredentialError)
    expect(() => sessionForToken(withExp(Math.floor(Date.now() / 1000) + 600), 'http://127.0.0.1:3000')).not.toThrow()

    const server = http.createServer(createMcpHttpHandler({ version: 't', appUrl: 'http://127.0.0.1:9' }))
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const { port } = server.address() as { port: number }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${withExp(Math.floor(Date.now() / 1000) - 5)}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      })
      expect(res.status).toBe(401)
      expect(res.headers.get('www-authenticate')).toContain('invalid_token')
    } finally {
      server.close()
    }
  })

  test('a cached session does not outlive its token: once expired, the next request is a 401', async () => {
    const t = encodeTinkerToken(base)
    const payload = JSON.parse(Buffer.from(t.slice(4), 'base64url').toString('utf-8'))
    const exp = Math.floor(Date.now() / 1000) + 2
    const token = 'tnk_' + Buffer.from(JSON.stringify({ ...payload, exp }), 'utf-8').toString('base64url')

    const server = http.createServer(createMcpHttpHandler({ version: 't', appUrl: 'http://127.0.0.1:9' }))
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const { port } = server.address() as { port: number }
    const post = () =>
      fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      })
    try {
      expect((await post()).status).toBe(200) // cached now
      await new Promise((r) => setTimeout(r, exp * 1000 - Date.now() + 50))
      expect((await post()).status).toBe(401)
    } finally {
      server.close()
    }
  })

  test('over HTTP: no key → 401 (GET too), an X25519 key → 401, GET with a key → 405, health → 200', async () => {
    const server = http.createServer(createMcpHttpHandler({ version: 't', appUrl: 'http://127.0.0.1:9' }))
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const { port } = server.address() as { port: number }
    const url = `http://127.0.0.1:${port}`
    try {
      const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
      const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }
      expect((await fetch(`${url}/mcp`, { method: 'POST', headers, body })).status).toBe(401)
      const e2e = encodeTinkerToken({ ...base, x25519PrivateKey: crypto.randomBytes(32) })
      const refused = await fetch(`${url}/mcp`, { method: 'POST', headers: { ...headers, Authorization: `Bearer ${e2e}` }, body })
      expect(refused.status).toBe(401)
      expect(((await refused.json()) as { error: { message: string } }).error.message).toContain('never be sent to a server')
      // No key: a GET is a 401 too (that's what makes an OAuth client sign in); with a key it's a 405.
      const probe = await fetch(`${url}/mcp`)
      expect(probe.status).toBe(401)
      expect(probe.headers.get('www-authenticate')).toBe('Bearer')
      expect((await fetch(`${url}/mcp`, { headers: { Authorization: `Bearer ${encodeTinkerToken(base)}` } })).status).toBe(405)
      expect((await fetch(`${url}/mcp/health`)).status).toBe(200)

      // A valid remote key gets the tool list (no app call needed for that).
      const ok = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: { ...headers, Authorization: `Bearer ${encodeTinkerToken(base)}` },
        body,
      })
      expect(ok.status).toBe(200)
      const listed = (await ok.json()) as { result: { tools: { name: string; _meta?: { securitySchemes?: unknown } }[] } }
      expect(listed.result.tools.map((t) => t.name)).toContain('read_note')
      for (const tool of listed.result.tools) {
        expect(tool._meta?.securitySchemes).toEqual([{ type: 'oauth2', scopes: ['mcp'] }])
      }
    } finally {
      server.close()
    }
  })
})
