/**
 * Interaction tests for pinning: the real `tinkernote pin`/`unpin`/`pinned`
 * commands and the real `tinkernote mcp` server (`pin_note`, `unpin_note`,
 * `list_pinned`), each run as a child process from source against a small fake
 * tinker-note server that keeps a pinned list and records every request.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { encodeTinkerToken } from '../connected-lib/src/api.js'

const cliEntry = path.join(import.meta.dir, 'tinker-note-cli.ts')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tinkernote-pin-'))

// --- fake server ------------------------------------------------------------

const TREE = [
  { name: 'inbox.md', type: 'file', path: 'inbox.md' },
  {
    name: 'projects',
    type: 'folder',
    path: 'projects',
    children: [
      { name: 'ideas.md', type: 'file', path: 'projects/ideas.md' },
      { name: 'roadmap.md', type: 'file', path: 'projects/roadmap.md' },
    ],
  },
]
let pinned: string[] = []
let requests: { method: string; path: string; body?: unknown; auth: string | null }[] = []

let server: ReturnType<typeof Bun.serve>
let token = ''

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      const body = req.method === 'PUT' ? await req.json() : undefined
      requests.push({ method: req.method, path: url.pathname, body, auth: req.headers.get('authorization') })
      if (req.method === 'GET' && url.pathname === '/api/files') return Response.json({ tree: TREE, cachedAt: 0, pinned, ordering: {} })
      if (req.method === 'PUT' && url.pathname === '/api/order/pin') {
        const { path: p, pinned: on } = body as { path: string; pinned: boolean }
        pinned = on ? (pinned.includes(p) ? pinned : [...pinned, p]) : pinned.filter((x) => x !== p)
        return Response.json({ ok: true, pinned })
      }
      return Response.json({ error: 'not found' }, { status: 404 })
    },
  })
  token = encodeTinkerToken({
    apiUrl: `http://127.0.0.1:${server.port}`,
    email: 'test@example.com',
    keyId: 'test-key',
    seed: crypto.randomBytes(32),
  })
})

afterAll(() => {
  server.stop(true)
  fs.rmSync(home, { recursive: true, force: true })
})

beforeEach(() => {
  pinned = []
  requests = []
})

/** Env for a child process: only our token, an empty home, no legacy ./.tinker-cli.env. */
function childEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('TINKER_')) env[k] = v
  return { ...env, HOME: home, USERPROFILE: home, TINKER_TOKEN: token }
}

/** Runs the CLI asynchronously, so the fake server in this process keeps answering. */
async function cli(...args: string[]) {
  const proc = Bun.spawn([process.execPath, cliEntry, ...args], { cwd: home, env: childEnv(), stdout: 'pipe', stderr: 'pipe' })
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  return { stdout, stderr, code }
}

const puts = () => requests.filter((r) => r.method === 'PUT')

// --- CLI --------------------------------------------------------------------

describe('tinkernote pin / unpin / pinned', () => {
  test('pin sends the path and prints the pinned list', async () => {
    pinned = ['projects']
    const r = await cli('pin', '/projects/ideas.md')
    expect(r.code).toBe(0)
    expect(r.stdout).toBe('pinned projects/ideas.md\nPinned:\n- projects/\n- projects/ideas.md\n')
    expect(puts()).toEqual([
      { method: 'PUT', path: '/api/order/pin', body: { path: 'projects/ideas.md', pinned: true }, auth: expect.stringMatching(/^Bearer /) },
    ])
  })

  test('pinning an already-pinned item writes nothing', async () => {
    pinned = ['inbox.md']
    const r = await cli('pin', 'inbox.md')
    expect(r.code).toBe(0)
    expect(r.stdout).toBe('inbox.md was already pinned\nPinned:\n- inbox.md\n')
    expect(puts()).toEqual([])
  })

  test('unpin removes it; unpinning something not pinned writes nothing', async () => {
    pinned = ['inbox.md', 'projects/roadmap.md']
    const r = await cli('unpin', 'inbox.md')
    expect(r.code).toBe(0)
    expect(r.stdout).toBe('unpinned inbox.md\nPinned:\n- projects/roadmap.md\n')
    expect(pinned).toEqual(['projects/roadmap.md'])

    requests = []
    const again = await cli('unpin', 'inbox.md')
    expect(again.code).toBe(0)
    expect(again.stdout).toContain('inbox.md was not pinned')
    expect(puts()).toEqual([])
  })

  test('unpin clears a stale pin whose note is gone', async () => {
    pinned = ['gone.md']
    const r = await cli('unpin', 'gone.md')
    expect(r.code).toBe(0)
    expect(pinned).toEqual([])
    expect(r.stdout).toBe('unpinned gone.md\nNo pinned notes or folders.\n')
  })

  test('pinned lists existing pins in pin order and skips stale ones', async () => {
    pinned = ['projects/roadmap.md', 'gone.md', 'projects']
    const r = await cli('pinned')
    expect(r.stdout).toBe('Pinned:\n- projects/roadmap.md\n- projects/\n')
    const j = await cli('pinned', '--json')
    expect(JSON.parse(j.stdout)).toEqual([
      { path: 'projects/roadmap.md', type: 'file' },
      { path: 'projects', type: 'folder' },
    ])
  })

  test('--json prints the result object', async () => {
    const r = await cli('pin', 'projects', '--json')
    expect(r.code).toBe(0)
    expect(JSON.parse(r.stdout)).toEqual({ path: 'projects', pinned: true, changed: true, list: [{ path: 'projects', type: 'folder' }] })
  })

  test('a missing path exits 1 and saves nothing', async () => {
    const r = await cli('pin', 'projects/nope.md')
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('No note or folder at "projects/nope.md"')
    expect(puts()).toEqual([])
  })

  test('no path exits 2 without calling the server', async () => {
    const r = await cli('unpin')
    expect(r.code).toBe(2)
    expect(r.stderr).toContain('usage: unpin <path>')
    expect(requests).toEqual([])
  })

  test('is listed in help', async () => {
    const r = await cli('help')
    expect(r.stdout).toContain('pin <path>')
    expect(r.stdout).toContain('unpin <path>')
    expect(r.stdout).toContain('pinned ')
  })
})

// --- MCP --------------------------------------------------------------------

describe('pin tools over stdio MCP', () => {
  let client: Client

  beforeAll(async () => {
    const transport = new StdioClientTransport({ command: process.execPath, args: [cliEntry, 'mcp'], cwd: home, env: childEnv(), stderr: 'ignore' })
    client = new Client({ name: 'test', version: '0.0.0' })
    await client.connect(transport)
  }, 30_000)

  afterAll(async () => {
    await client?.close()
  })

  async function call(name: string, args: Record<string, unknown>) {
    return (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] }
  }

  test('pin_note, list_pinned, unpin_note', async () => {
    const p = await call('pin_note', { path: 'projects/ideas.md' })
    expect(p.isError).toBeUndefined()
    expect(p.content[0].text).toBe('pinned projects/ideas.md\nPinned:\n- projects/ideas.md')

    await call('pin_note', { path: 'projects' })
    expect((await call('list_pinned', {})).content[0].text).toBe('Pinned:\n- projects/ideas.md\n- projects/')

    const u = await call('unpin_note', { path: 'projects/ideas.md' })
    expect(u.content[0].text).toBe('unpinned projects/ideas.md\nPinned:\n- projects/')
    expect(pinned).toEqual(['projects'])
  })

  test('a missing path is a tool error and saves nothing', async () => {
    const r = await call('pin_note', { path: 'nope.md' })
    expect(r.isError).toBe(true)
    expect(r.content[0].text).toContain('No note or folder at "nope.md"')
    expect(puts()).toEqual([])
  })
})
