/**
 * Interaction tests for reordering: the real `tinkernote reorder` command and
 * the real `tinkernote mcp` server (`reorder_note`), each run as a child
 * process from source against a small fake tinker-note server that keeps a
 * folder order and records every request.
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
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tinkernote-reorder-'))

// --- fake server ------------------------------------------------------------

type Node = { name: string; type: 'file' | 'folder'; path: string; children?: Node[] }

/** Folder → names, as on disk (alphabetical); the saved order is applied on read, like buildFileTree. */
const DISK: Record<string, string[]> = {
  '': ['inbox.md', 'projects'],
  projects: ['archive', 'ideas.md', 'roadmap.md'],
  'projects/archive': ['old.md'],
}
let saved: Record<string, string[]> = {}
let requests: { method: string; path: string; body?: unknown; auth: string | null }[] = []

function buildTree(folder: string): Node[] {
  const names = DISK[folder]
  const order = saved[folder]
  const sorted = order
    ? [...names.filter((n) => order.includes(n)).sort((a, b) => order.indexOf(a) - order.indexOf(b)), ...names.filter((n) => !order.includes(n))]
    : names
  return sorted.map((name) => {
    const p = folder ? `${folder}/${name}` : name
    return DISK[p] ? { name, type: 'folder', path: p, children: buildTree(p) } : { name, type: 'file', path: p }
  })
}

let server: ReturnType<typeof Bun.serve>
let token = ''

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      const body = req.method === 'PUT' ? await req.json() : undefined
      requests.push({ method: req.method, path: url.pathname, body, auth: req.headers.get('authorization') })
      if (req.method === 'GET' && url.pathname === '/api/files') return Response.json({ tree: buildTree('') })
      if (req.method === 'PUT' && url.pathname === '/api/order') {
        const { folderPath, order } = body as { folderPath: string; order: string[] }
        saved[folderPath] = order
        return Response.json({ ok: true })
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
  saved = {}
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

describe('tinkernote reorder', () => {
  test('--top writes the full folder order and prints it as a numbered list', async () => {
    const r = await cli('reorder', 'projects/roadmap.md', '--top')
    expect(r.code).toBe(0)
    expect(r.stdout).toBe('moved projects/roadmap.md to position 1 in projects\n1. roadmap.md\n2. archive\n3. ideas.md\n')
    expect(puts()).toEqual([
      { method: 'PUT', path: '/api/order', body: { folderPath: 'projects', order: ['roadmap.md', 'archive', 'ideas.md'] }, auth: expect.stringMatching(/^Bearer /) },
    ])
  })

  test('starts from the saved order, not alphabetical', async () => {
    saved.projects = ['ideas.md', 'roadmap.md', 'archive']
    const r = await cli('reorder', 'projects/archive', '--after', 'projects/ideas.md')
    expect(r.code).toBe(0)
    expect(saved.projects).toEqual(['ideas.md', 'archive', 'roadmap.md'])
  })

  test('--bottom, --position (clamped) and --before', async () => {
    expect((await cli('reorder', 'projects/archive', '--bottom')).code).toBe(0)
    expect(saved.projects).toEqual(['ideas.md', 'roadmap.md', 'archive'])
    expect((await cli('reorder', 'projects/ideas.md', '--position', '99')).code).toBe(0)
    expect(saved.projects).toEqual(['roadmap.md', 'archive', 'ideas.md'])
    expect((await cli('reorder', 'projects/ideas.md', '--before', 'projects/roadmap.md')).code).toBe(0)
    expect(saved.projects).toEqual(['ideas.md', 'roadmap.md', 'archive'])
  })

  test('accepts the flag before the path (`--top <path>`)', async () => {
    const r = await cli('reorder', '--top', 'projects/ideas.md')
    expect(r.code).toBe(0)
    expect(saved.projects?.[0]).toBe('ideas.md')
  })

  test('a root item is saved with an empty folderPath', async () => {
    const r = await cli('reorder', 'inbox.md', '--bottom')
    expect(r.code).toBe(0)
    expect(r.stdout).toContain('in vault root')
    expect(puts()[0].body).toEqual({ folderPath: '', order: ['projects', 'inbox.md'] })
  })

  test('--json prints the result object', async () => {
    const r = await cli('reorder', 'projects/ideas.md', '--top', '--json')
    expect(r.code).toBe(0)
    expect(JSON.parse(r.stdout)).toEqual({ path: 'projects/ideas.md', folder: 'projects', position: 1, order: ['ideas.md', 'archive', 'roadmap.md'] })
  })

  test.each([
    [[], 'usage: reorder'],
    [['projects/ideas.md'], 'exactly one of'],
    [['projects/ideas.md', '--top', '--bottom'], 'exactly one of'],
    [['projects/ideas.md', '--position', '0'], '--position must be'],
    [['projects/ideas.md', '--position', 'two'], '--position must be'],
    [['projects/ideas.md', '--before'], '--before requires a value'],
  ])('bad arguments %p exit 2 without calling the server', async (args, message) => {
    const r = await cli('reorder', ...args)
    expect(r.code).toBe(2)
    expect(r.stderr).toContain(message)
    expect(requests).toEqual([])
  })

  test.each([
    [['projects/nope.md', '--top'], 'No note or folder at "projects/nope.md"'],
    [['projects/ideas.md', '--before', 'inbox.md'], 'not in the same folder'],
    [['projects/ideas.md', '--after', 'projects/ideas.md'], 'before or after itself'],
    [['projects/ideas.md', '--after', 'projects/missing.md'], 'No note or folder at "projects/missing.md"'],
  ])('refused request %p exits 1 and saves nothing', async (args, message) => {
    const r = await cli('reorder', ...args)
    expect(r.code).toBe(1)
    expect(r.stderr).toContain(message)
    expect(puts()).toEqual([])
  })

  test('--json errors go to stderr as JSON', async () => {
    const r = await cli('reorder', 'projects/nope.md', '--top', '--json')
    expect(r.code).toBe(1)
    expect(r.stdout).toBe('')
    expect(JSON.parse(r.stderr)).toEqual({ ok: false, error: 'No note or folder at "projects/nope.md"' })
  })

  test('is listed in help', async () => {
    const r = await cli('help')
    expect(r.stdout).toContain('reorder <path> <where>')
  })
})

// --- MCP --------------------------------------------------------------------

describe('reorder_note over stdio MCP', () => {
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

  test('moves an item and returns the numbered order', async () => {
    const r = await call('reorder_note', { path: 'projects/ideas.md', after: 'projects/roadmap.md' })
    expect(r.isError).toBeUndefined()
    expect(r.content[0].text).toBe('moved projects/ideas.md to position 3 in projects\n1. archive\n2. roadmap.md\n3. ideas.md')
    expect(saved.projects).toEqual(['archive', 'roadmap.md', 'ideas.md'])
  })

  test('list_notes then shows the new order', async () => {
    saved.projects = ['roadmap.md', 'ideas.md', 'archive']
    const r = await call('list_notes', { path: 'projects' })
    expect(JSON.parse(r.content[0].text).map((n: { path: string }) => n.path)).toEqual([
      'projects',
      'projects/roadmap.md',
      'projects/ideas.md',
      'projects/archive',
      'projects/archive/old.md',
    ])
  })

  test('numeric position and leading-slash paths', async () => {
    const r = await call('reorder_note', { path: '/projects/archive/', position: 2 })
    expect(r.isError).toBeUndefined()
    expect(saved.projects).toEqual(['ideas.md', 'archive', 'roadmap.md'])
  })

  test.each([
    [{ path: 'projects/ideas.md' }, 'Give exactly one of'],
    [{ path: 'projects/ideas.md', position: 'top', before: 'projects/archive' }, 'Give exactly one of'],
    [{ path: 'projects/nope.md', position: 'top' }, 'No note or folder'],
    [{ path: 'projects/ideas.md', before: 'inbox.md' }, 'move_note'],
  ])('refuses %p as a tool error and saves nothing', async (args, message) => {
    const r = await call('reorder_note', args)
    expect(r.isError).toBe(true)
    expect(r.content[0].text).toContain(message)
    expect(puts()).toEqual([])
  })
})
