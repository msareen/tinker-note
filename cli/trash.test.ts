/**
 * Interaction tests for the recycle bin: the real `tinkernote trash` command and
 * the real `tinkernote mcp` server (`list_deleted`, `read_deleted`,
 * `restore_deleted`, `purge_deleted`, `empty_recycle_bin`), each run as a child
 * process from source against a small fake tinker-note server (plaintext vault)
 * that keeps a recycle bin and records every request.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { encodeTinkerToken } from '../connected-lib/src/api.js'
import { findDeleted, RecycleError, type DeletedNote } from '../connected-lib/src/recycle.js'

const cliEntry = path.join(import.meta.dir, 'tinker-note-cli.ts')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tinkernote-trash-'))

// --- fake server ------------------------------------------------------------

interface Entry {
  id: string
  fileName: string
  fileLocation: string
  deletedAt: string
  size: number
  content: string
}

const A = 'aaaa1111-0000-4000-8000-000000000001'
const B = 'bbbb2222-0000-4000-8000-000000000002'
const C = 'bbbb3333-0000-4000-8000-000000000003'

let bin: Entry[] = []
let existing = new Set<string>()
/** Refuse DELETE /api/recycle like the remote MCP service does for a route off its allowlist. */
let refuseDeletes = false
let requests: { method: string; path: string; query: string; body?: unknown }[] = []

let server: ReturnType<typeof Bun.serve>
let token = ''

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      const q = url.searchParams
      const body = req.method === 'POST' ? await req.json() : undefined
      requests.push({ method: req.method, path: url.pathname, query: url.search, body })
      const notFound = (id: string) => Response.json({ error: `Recycle entry not found: ${id}` }, { status: 404 })

      if (url.pathname === '/api/vault') return Response.json({ error: 'no vault' }, { status: 404 })
      if (url.pathname === '/api/recycle' && req.method === 'GET') {
        const id = q.get('id')
        if (!id) return Response.json({ entries: bin.map(({ content: _c, ...e }) => e) })
        const e = bin.find((x) => x.id === id)
        return e ? Response.json({ id, fileName: e.fileName, content: e.content }) : notFound(id)
      }
      if (url.pathname === '/api/recycle' && req.method === 'DELETE') {
        if (refuseDeletes) return Response.json({ error: 'remote-mcp-not-allowed' }, { status: 403 })
        if (q.get('all') === '1') {
          bin = []
          return Response.json({ ok: true })
        }
        const id = q.get('id')!
        if (!bin.some((x) => x.id === id)) return notFound(id)
        bin = bin.filter((x) => x.id !== id)
        return Response.json({ ok: true })
      }
      if (url.pathname === '/api/recycle/restore' && req.method === 'POST') {
        const { id, conflict } = body as { id: string; conflict: string }
        const e = bin.find((x) => x.id === id)
        if (!e) return notFound(id)
        let dest = e.fileLocation ? `${e.fileLocation}/${e.fileName}` : e.fileName
        if (existing.has(dest)) {
          if (conflict === 'fail') return Response.json({ error: 'exists', conflict: true }, { status: 409 })
          dest = dest.replace(/\.md$/, ' (restored 1).md')
        }
        existing.add(dest)
        bin = bin.filter((x) => x.id !== id)
        return Response.json({ ok: true, restoredPath: dest })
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
  bin = [
    { id: A, fileName: 'idea.md', fileLocation: 'notes', deletedAt: '2026-12-19T10:00:00.000Z', size: 12, content: '# Idea\n' },
    { id: B, fileName: 'log.md', fileLocation: '', deletedAt: '2026-12-20T09:30:00.000Z', size: 2048, content: 'newest log\n' },
    { id: C, fileName: 'log.md', fileLocation: '', deletedAt: '2026-12-18T08:00:00.000Z', size: 5, content: 'older log\n' },
  ]
  existing = new Set()
  refuseDeletes = false
  requests = []
})

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('TINKER_')) env[k] = v
  return { ...env, HOME: home, USERPROFILE: home, TINKER_TOKEN: token }
}

async function cli(...args: string[]) {
  const proc = Bun.spawn([process.execPath, cliEntry, ...args], { cwd: home, env: childEnv(), stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' })
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  return { stdout, stderr, code }
}

const deletes = () => requests.filter((r) => r.method === 'DELETE')

const LIST =
  '3 in the recycle bin (newest first):\n' +
  '  bbbb2222  2026-12-20 09:30 UTC  log.md  (2.0 KB)\n' +
  '  aaaa1111  2026-12-19 10:00 UTC  notes/idea.md  (12 B)\n' +
  '  bbbb3333  2026-12-18 08:00 UTC  log.md  (5 B)'

// --- entry lookup -----------------------------------------------------------

describe('findDeleted', () => {
  const notes: DeletedNote[] = [
    { id: B, path: 'log.md', deletedAt: '2026-12-20', size: 1 },
    { id: A, path: 'notes/idea.md', deletedAt: '2026-12-19', size: 1 },
    { id: C, path: 'log.md', deletedAt: '2026-12-18', size: 1 },
  ]

  test('by id, by unique prefix, by path (newest deletion)', () => {
    expect(findDeleted(notes, C).id).toBe(C)
    expect(findDeleted(notes, 'aaaa').id).toBe(A)
    expect(findDeleted(notes, '/notes/idea.md').id).toBe(A)
    expect(findDeleted(notes, 'log.md').id).toBe(B)
  })

  test('refuses an ambiguous prefix, a too-short prefix, and (unique) a path deleted twice', () => {
    expect(() => findDeleted(notes, 'bbbb')).toThrow(/matches 2 deleted notes/)
    expect(() => findDeleted(notes, 'aaa')).toThrow(RecycleError)
    expect(() => findDeleted(notes, 'log.md', { unique: true })).toThrow(/deleted 2 times/)
    expect(() => findDeleted(notes, ' ')).toThrow(RecycleError)
  })
})

// --- CLI --------------------------------------------------------------------

describe('tinkernote trash', () => {
  test('ls (the default) lists newest first; --json gives the entries', async () => {
    expect((await cli('trash')).stdout).toBe(LIST + '\n')
    expect((await cli('trash', 'ls')).stdout).toBe(LIST + '\n')
    const j = JSON.parse((await cli('trash', 'ls', '--json')).stdout)
    expect(j[0]).toEqual({ id: B, path: 'log.md', deletedAt: '2026-12-20T09:30:00.000Z', size: 2048 })
  })

  test('an empty bin says so', async () => {
    bin = []
    expect((await cli('trash', 'ls')).stdout).toBe('The recycle bin is empty.\n')
  })

  test('show prints the deleted note', async () => {
    const r = await cli('trash', 'show', 'notes/idea.md')
    expect(r.code).toBe(0)
    expect(r.stdout).toBe('# Idea\n')
  })

  test('restore puts it back; a taken path gets a (restored N) name', async () => {
    const r = await cli('trash', 'restore', 'aaaa1111')
    expect(r.stdout).toBe('restored notes/idea.md\n')
    expect(requests.find((x) => x.path === '/api/recycle/restore')?.body).toEqual({ id: A, conflict: 'rename' })

    existing.add('log.md')
    const taken = await cli('trash', 'restore', 'log.md')
    expect(taken.stdout).toBe('restored log.md as log (restored 1).md (log.md is taken)\n')
    expect(bin.map((e) => e.id)).toEqual([C]) // the newest log.md went back
  })

  test('rm needs --yes without a terminal, then deletes for good', async () => {
    const refused = await cli('trash', 'rm', 'aaaa1111')
    expect(refused.code).toBe(2)
    expect(refused.stderr).toContain('cannot be undone')
    expect(deletes()).toEqual([])

    const r = await cli('trash', 'rm', 'aaaa1111', '--yes')
    expect(r.code).toBe(0)
    expect(r.stdout).toBe('deleted notes/idea.md (aaaa1111) from the recycle bin for good\n')
    expect(bin.map((e) => e.id)).toEqual([B, C])
  })

  test('rm of a path deleted twice asks for the id and deletes nothing', async () => {
    const r = await cli('trash', 'rm', 'log.md', '--yes')
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('log.md was deleted 2 times')
    expect(deletes()).toEqual([])
  })

  test('empty needs --yes, then empties; an empty bin is left alone', async () => {
    expect((await cli('trash', 'empty')).code).toBe(2)
    expect(bin).toHaveLength(3)

    const r = await cli('trash', 'empty', '--yes')
    expect(r.stdout).toBe('emptied the recycle bin: 3 notes deleted for good\n')
    expect(bin).toEqual([])

    requests = []
    expect((await cli('trash', 'empty')).stdout).toBe('The recycle bin was already empty.\n')
    expect(deletes()).toEqual([])
  })

  test('nothing matching exits 1; no ref or an unknown subcommand exits 2', async () => {
    const miss = await cli('trash', 'restore', 'nope.md')
    expect(miss.code).toBe(1)
    expect(miss.stderr).toContain('Nothing in the recycle bin matches "nope.md"')
    expect((await cli('trash', 'restore')).code).toBe(2)
    expect((await cli('trash', 'frobnicate')).code).toBe(2)
  })

  test('remote MCP refusing a permanent delete is explained', async () => {
    refuseDeletes = true
    const r = await cli('trash', 'empty', '--yes')
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('not available through remote MCP')
  })

  test('is listed in help', async () => {
    const r = await cli('help')
    expect(r.stdout).toContain('trash ls')
    expect(r.stdout).toContain('trash restore <ref>')
    expect(r.stdout).toContain('trash empty')
  })
})

// --- MCP --------------------------------------------------------------------

describe('recycle bin tools over stdio MCP', () => {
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

  test('list_deleted, read_deleted, restore_deleted', async () => {
    expect((await call('list_deleted', {})).content[0].text).toBe(LIST)
    expect((await call('read_deleted', { ref: 'bbbb3333' })).content[0].text).toBe('older log\n')
    expect((await call('restore_deleted', { ref: 'notes/idea.md' })).content[0].text).toBe('restored notes/idea.md')
    expect(bin.map((e) => e.id)).toEqual([B, C])
  })

  test('purge_deleted and empty_recycle_bin', async () => {
    expect((await call('purge_deleted', { ref: C })).content[0].text).toBe('deleted log.md (bbbb3333) from the recycle bin for good')
    expect((await call('empty_recycle_bin', {})).content[0].text).toBe('emptied the recycle bin: 2 notes deleted for good')
    expect(bin).toEqual([])
  })

  test('an ambiguous or unknown ref is a tool error', async () => {
    const amb = await call('purge_deleted', { ref: 'log.md' })
    expect(amb.isError).toBe(true)
    expect(amb.content[0].text).toContain('deleted 2 times')
    const miss = await call('restore_deleted', { ref: 'zzzz' })
    expect(miss.isError).toBe(true)
    expect(deletes()).toEqual([])
  })

  test('remote MCP refusal is a tool error', async () => {
    refuseDeletes = true
    const r = await call('empty_recycle_bin', {})
    expect(r.isError).toBe(true)
    expect(r.content[0].text).toContain('not available through remote MCP')
  })
})
