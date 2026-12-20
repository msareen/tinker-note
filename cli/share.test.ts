/**
 * Interaction tests for share links: the real `tinkernote share`/`unshare`/
 * `shared` commands, `write` and `todo` refreshing a shared note's page, and the
 * real `tinkernote mcp` server (`share_note`, `unshare_note`, `list_shared`,
 * `write_note`), each run as a child process from source against a small fake
 * tinker-note server (plaintext vault) that keeps notes and share links and
 * records every request.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { encodeTinkerToken } from '../connected-lib/src/api.js'
import { shareableContent } from '../connected-lib/src/shareContent.js'

const cliEntry = path.join(import.meta.dir, 'tinker-note-cli.ts')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tinkernote-share-'))

// --- fake server ------------------------------------------------------------

const TODO = '---\ntype: todo\ntitle: Pay rent\nstatus: open\n---\n\n- [ ] transfer\n'

let files: Record<string, string> = {}
/** path → token */
let shares: Record<string, string> = {}
/** path → the plaintext the share page serves */
let sharedCopies: Record<string, { title: string; content: string }> = {}
/** Answer `GET /api/share/status` like a server from before `shares` was added. */
let legacyStatus = false
/** Answer share writes like the remote MCP service does for a route off its allowlist. */
let refuseShareWrites = false
/** Send each link's public `url`, as the real server does (from APP_URL / NEXTAUTH_URL); null = an older server that sends tokens only. */
let publicOrigin: string | null = null
const linkOf = (t: string) => (publicOrigin ? { url: `${publicOrigin}/share/${t}` } : {})
let requests: { method: string; path: string; query: string; body?: unknown }[] = []

let server: ReturnType<typeof Bun.serve>
let token = ''

function tree() {
  const root: { name: string; type: string; path: string; children?: unknown[] }[] = []
  const folders = new Map<string, { children: unknown[] }>()
  for (const p of Object.keys(files).sort()) {
    const parts = p.split('/')
    let level = root
    for (let i = 0; i < parts.length - 1; i++) {
      const fp = parts.slice(0, i + 1).join('/')
      let f = folders.get(fp)
      if (!f) {
        const node = { name: parts[i], type: 'folder', path: fp, children: [] as unknown[] }
        level.push(node)
        folders.set(fp, node)
        f = node
      }
      level = f.children as typeof root
    }
    level.push({ name: parts.at(-1)!, type: 'file', path: p })
  }
  return root
}

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      const q = url.searchParams
      const body = req.method === 'POST' || req.method === 'PUT' ? await req.json() : undefined
      requests.push({ method: req.method, path: url.pathname, query: url.search, body })
      const refused = () => Response.json({ error: 'remote-mcp-not-allowed' }, { status: 403 })

      if (url.pathname === '/api/vault') return Response.json({ error: 'no vault' }, { status: 404 })
      if (url.pathname === '/api/blog/status') return Response.json({ publishedPaths: [] })
      if (url.pathname === '/api/files') {
        if (req.method === 'GET' && !q.get('path')) return Response.json({ tree: tree(), cachedAt: 0 })
        if (req.method === 'GET') {
          const c = files[q.get('path')!]
          return c === undefined ? Response.json({ error: 'File not found' }, { status: 404 }) : Response.json({ path: q.get('path'), content: c })
        }
        const { path: p, content } = body as { path: string; content: string }
        if (req.method === 'POST' && files[p] !== undefined) return Response.json({ error: 'File already exists' }, { status: 409 })
        files[p] = content
        return Response.json({ ok: true, mtime: 1 })
      }
      if (url.pathname === '/api/share/status') {
        const sharedPaths = Object.keys(shares)
        return Response.json(legacyStatus ? { sharedPaths } : { sharedPaths, shares: sharedPaths.map((p) => ({ path: p, token: shares[p], ...linkOf(shares[p]) })) })
      }
      if (url.pathname === '/api/share') {
        if (req.method === 'GET') {
          const t = shares[q.get('path')!]
          return Response.json({ token: t ?? null, ...(t ? linkOf(t) : {}) })
        }
        if (refuseShareWrites) return refused()
        if (req.method === 'POST') {
          const { path: p, title, content } = body as { path: string; title: string; content: string }
          shares[p] ??= `tok-${p.replace(/\W/g, '')}`
          sharedCopies[p] = { title, content }
          return Response.json({ token: shares[p], ...linkOf(shares[p]) })
        }
        if (req.method === 'DELETE') {
          delete shares[q.get('path')!]
          delete sharedCopies[q.get('path')!]
          return Response.json({ ok: true })
        }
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
  files = { 'notes/idea.md': '# Idea\n\nthoughts', 'notes/pic.md': 'look ![x](media://abc.png)', 'Todos/t-abc123.md': TODO }
  shares = {}
  sharedCopies = {}
  legacyStatus = false
  refuseShareWrites = false
  publicOrigin = null
  requests = []
})

const base = () => `http://127.0.0.1:${server.port}`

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

const shareWrites = () => requests.filter((r) => r.path === '/api/share' && r.method !== 'GET')

// --- shared content ---------------------------------------------------------

describe('shareableContent', () => {
  test('a note is shared as it is, titled by its file name', () => {
    expect(shareableContent('a/My Note.md', '# hi')).toEqual({ title: 'My Note', content: '# hi' })
    expect(shareableContent('page.HTML', '<p>x</p>').title).toBe('page')
  })

  test('a todo becomes a readable page', () => {
    const r = shareableContent('Todos/t-abc123.md', TODO)
    expect(r.title).toBe('Pay rent')
    expect(r.content).toContain('title: "Pay rent"')
    expect(r.content).toContain('**To do**')
    expect(r.content).not.toContain('type: todo')
  })
})

// --- CLI --------------------------------------------------------------------

describe('tinkernote share / unshare / shared', () => {
  test('share --yes sends the plaintext and prints the link', async () => {
    const r = await cli('share', '/notes/idea.md', '--yes')
    expect(r.code).toBe(0)
    expect(r.stdout).toBe(`shared notes/idea.md → ${base()}/share/tok-notesideamd\n`)
    expect(sharedCopies['notes/idea.md']).toEqual({ title: 'idea', content: '# Idea\n\nthoughts' })
  })

  test('sharing again keeps the link and says it refreshed the page', async () => {
    shares['notes/idea.md'] = 'old-token'
    const r = await cli('share', 'notes/idea.md', '--yes')
    expect(r.stdout).toBe(`updated the shared copy of notes/idea.md → ${base()}/share/old-token\n`)
  })

  test('a todo is shared as its readable page', async () => {
    await cli('share', 'Todos/t-abc123.md', '--yes')
    expect(sharedCopies['Todos/t-abc123.md'].title).toBe('Pay rent')
    expect(sharedCopies['Todos/t-abc123.md'].content).toContain('**To do**')
  })

  test('a note with attachments warns they are not public', async () => {
    const r = await cli('share', 'notes/pic.md', '--yes')
    expect(r.stdout).toContain('warning: This note has attachments')
  })

  test('without --yes and no terminal it refuses and shares nothing', async () => {
    const r = await cli('share', 'notes/idea.md')
    expect(r.code).toBe(2)
    expect(r.stderr).toContain('NOT end-to-end encrypted')
    expect(shareWrites()).toEqual([])
  })

  test('--json needs --yes, then prints the result', async () => {
    const refused = await cli('share', 'notes/idea.md', '--json')
    expect(refused.code).toBe(2)
    const r = await cli('share', 'notes/idea.md', '--json', '--yes')
    expect(JSON.parse(r.stdout)).toEqual({ path: 'notes/idea.md', title: 'idea', url: `${base()}/share/tok-notesideamd`, reshared: false, warnings: [] })
  })

  test('a missing note exits 1 and shares nothing', async () => {
    const r = await cli('share', 'notes/nope.md', '--yes')
    expect(r.code).toBe(1)
    expect(shareWrites()).toEqual([])
  })

  test('unshare revokes; a note with no link is left alone', async () => {
    shares['notes/idea.md'] = 't1'
    const r = await cli('unshare', 'notes/idea.md')
    expect(r.stdout).toBe('revoked the share link of notes/idea.md\n')
    expect(shares).toEqual({})

    requests = []
    const again = await cli('unshare', 'notes/idea.md')
    expect(again.stdout).toBe('notes/idea.md has no share link; nothing changed\n')
    expect(shareWrites()).toEqual([])
  })

  test('shared lists links, also from an older server that sends paths only', async () => {
    expect((await cli('shared')).stdout).toBe('no notes have a share link\n')
    shares = { 'notes/idea.md': 't1', 'Todos/t-abc123.md': 't2' }
    const expected = `2 shared\n  notes/idea.md → ${base()}/share/t1\n  Todos/t-abc123.md → ${base()}/share/t2\n`
    expect((await cli('shared')).stdout).toBe(expected)
    legacyStatus = true
    expect((await cli('shared')).stdout).toBe(expected)
  })

  test('write refreshes a shared note and says so; an unshared note is not shared by it', async () => {
    shares['notes/idea.md'] = 't1'
    const r = await cli('write', 'notes/idea.md', '--content', '# Idea v2')
    expect(r.code).toBe(0)
    expect(r.stdout).toBe(`updated notes/idea.md\nalso updated its shared copy → ${base()}/share/t1\n`)
    expect(sharedCopies['notes/idea.md'].content).toBe('# Idea v2')

    requests = []
    await cli('write', 'notes/pic.md', '--content', 'plain')
    expect(shareWrites()).toEqual([])
  })

  test('a write whose page cannot be refreshed still succeeds, with a warning', async () => {
    shares['notes/idea.md'] = 't1'
    refuseShareWrites = true
    const r = await cli('write', 'notes/idea.md', '--content', 'v3')
    expect(r.code).toBe(0)
    expect(files['notes/idea.md']).toBe('v3')
    expect(r.stderr).toContain('remote MCP cannot update the shared copy')
  })

  test('remote MCP refusing a share is explained', async () => {
    refuseShareWrites = true
    const r = await cli('share', 'notes/idea.md', '--yes')
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('Share links cannot be made or revoked through remote MCP')
  })

  test("links are the server's public ones when it sends them, not the address the CLI calls", async () => {
    publicOrigin = 'https://notes.example.org'
    expect((await cli('share', 'notes/idea.md', '--yes')).stdout).toContain('https://notes.example.org/share/tok-notesideamd')
    expect((await cli('write', 'notes/idea.md', '--content', 'v2')).stdout).toContain('→ https://notes.example.org/share/tok-notesideamd')
    expect((await cli('shared')).stdout).toBe('1 shared\n  notes/idea.md → https://notes.example.org/share/tok-notesideamd\n')
    legacyStatus = true // paths only: each token is asked for, and its url used
    expect((await cli('shared')).stdout).toBe('1 shared\n  notes/idea.md → https://notes.example.org/share/tok-notesideamd\n')
  })

  test('a todo edit whose shared page cannot be refreshed still succeeds, with a warning', async () => {
    shares['Todos/t-abc123.md'] = 't2'
    refuseShareWrites = true
    const r = await cli('todo', 'done', 'abc123')
    expect(r.code).toBe(0)
    expect(files['Todos/t-abc123.md']).toContain('status: done')
    expect(r.stdout).toStartWith('done ')
    expect(r.stderr).toContain('warning: The note was saved. It has a share link, but remote MCP cannot update the shared copy')
    const j = await cli('todo', 'reopen', 'abc123', '--json')
    expect(JSON.parse(j.stdout).shareWarning).toContain('remote MCP cannot update the shared copy')
    const s = await cli('todo', 'step', 'abc123', '--check', '1', '--json')
    expect(JSON.parse(s.stdout).shareWarning).toContain('remote MCP cannot update the shared copy')
  })

  test('a todo edit refreshes its shared page', async () => {
    shares['Todos/t-abc123.md'] = 't2'
    const r = await cli('todo', 'done', 'abc123')
    expect(r.code).toBe(0)
    expect(sharedCopies['Todos/t-abc123.md'].content).toContain('**Done**')
  })

  test('is listed in help', async () => {
    const r = await cli('help')
    expect(r.stdout).toContain('share <path>')
    expect(r.stdout).toContain('unshare <path>')
    expect(r.stdout).toContain('shared ')
  })
})

// --- MCP --------------------------------------------------------------------

describe('share tools over stdio MCP', () => {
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

  test('share_note, list_shared, write_note, unshare_note', async () => {
    const s = await call('share_note', { path: 'notes/idea.md' })
    expect(s.isError).toBeUndefined()
    expect(s.content[0].text).toBe(`shared notes/idea.md → ${base()}/share/tok-notesideamd`)

    expect((await call('list_shared', {})).content[0].text).toBe(`1 shared\n  notes/idea.md → ${base()}/share/tok-notesideamd`)

    const w = await call('write_note', { path: 'notes/idea.md', content: 'new text' })
    expect(w.content[0].text).toBe(`updated notes/idea.md\nalso updated its shared copy → ${base()}/share/tok-notesideamd`)
    expect(sharedCopies['notes/idea.md'].content).toBe('new text')

    const u = await call('unshare_note', { path: 'notes/idea.md' })
    expect(u.content[0].text).toBe('revoked the share link of notes/idea.md')
    expect(shares).toEqual({})
  })

  test("list_shared gives the server's public links", async () => {
    publicOrigin = 'https://notes.example.org'
    shares['notes/idea.md'] = 't1'
    const r = await call('list_shared', {})
    expect(r.content[0].text).toContain('notes/idea.md → https://notes.example.org/share/t1')
  })

  test('a todo tool whose shared page cannot be refreshed warns in its text', async () => {
    shares['Todos/t-abc123.md'] = 't2'
    refuseShareWrites = true
    const r = await call('complete_todo', { todo: 'abc123' })
    expect(r.isError).toBeFalsy()
    expect(r.content[0].text).toContain('\nwarning: The note was saved. It has a share link, but remote MCP cannot update the shared copy')
    const u = await call('update_todo', { todo: 'abc123', status: 'open' })
    expect(u.content[0].text).toContain('warning: ')
  })

  test('remote MCP refusal is a tool error', async () => {
    refuseShareWrites = true
    const r = await call('share_note', { path: 'notes/idea.md' })
    expect(r.isError).toBe(true)
    expect(r.content[0].text).toContain('Share links cannot be made or revoked through remote MCP')
  })

  test('a missing note is a tool error', async () => {
    const r = await call('share_note', { path: 'nope.md' })
    expect(r.isError).toBe(true)
    expect(shareWrites()).toEqual([])
  })
})
