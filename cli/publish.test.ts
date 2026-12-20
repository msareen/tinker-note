/**
 * Interaction tests for publishing: the real `tinkernote publish | unpublish |
 * published | write` commands and the real `tinkernote mcp` server
 * (`publish_note`, `unpublish_note`, `list_published`, `write_note`), each run
 * as a child process from source against a fake tinker-note server (a
 * plaintext vault) that records every request. The encrypted-vault cases are
 * unit-tested in connected-lib/blog.test.ts.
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
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tinkernote-publish-'))

// --- fake server ------------------------------------------------------------

let notes: Record<string, string> = {}
let published = new Map<string, { title?: string; content: string }>()
/** Answer every publish/unpublish with the remote-MCP refusal, as a remote key would get. */
let refuseAsRemote = false
/** Send `publicOrigin` from the blog config, as the real server does (APP_URL / NEXTAUTH_URL); null = an older server. */
let publicOrigin: string | null = null
let requests: { method: string; path: string; body?: Record<string, unknown> }[] = []

let server: ReturnType<typeof Bun.serve>
let token = ''
let base = ''

const remoteRefusal = () =>
  Response.json({ error: 'remote-mcp-not-allowed', message: 'This route is not available to remote MCP keys.' }, { status: 403 })

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      const body = req.method === 'POST' || req.method === 'PUT' ? ((await req.json()) as Record<string, unknown>) : undefined
      requests.push({ method: req.method, path: url.pathname, ...(body ? { body } : {}) })
      const route = `${req.method} ${url.pathname}`
      switch (route) {
        case 'GET /api/vault':
          return Response.json({ error: 'no vault' }, { status: 404 })
        case 'GET /api/files': {
          const p = url.searchParams.get('path')!
          return p in notes ? Response.json({ path: p, content: notes[p], mtime: 1 }) : Response.json({ error: 'File not found' }, { status: 404 })
        }
        case 'POST /api/files': {
          const p = body!.path as string
          if (p in notes) return Response.json({ error: 'File already exists' }, { status: 409 })
          notes[p] = body!.content as string
          return Response.json({ ok: true, path: p })
        }
        case 'PUT /api/files':
          notes[body!.path as string] = body!.content as string
          return Response.json({ ok: true })
        case 'GET /api/blog/status':
          return Response.json({ publishedPaths: [...published.keys()] })
        case 'GET /api/blog/config':
          return Response.json({ blogName: 'my-blog', blogDisplayName: '', ...(publicOrigin ? { publicOrigin } : {}) })
        case 'POST /api/blog/publish': {
          if (refuseAsRemote) return remoteRefusal()
          const content = body!.content as string
          if (content.length > 1_000_000) return Response.json({ error: 'Note is too large to publish (1 MB limit)' }, { status: 413 })
          published.set(body!.path as string, { title: body!.title as string | undefined, content })
          return Response.json({ ok: true })
        }
        case 'POST /api/blog/unpublish':
          if (refuseAsRemote) return remoteRefusal()
          published.delete(body!.path as string)
          return Response.json({ ok: true })
      }
      return Response.json({ error: 'not found' }, { status: 404 })
    },
  })
  base = `http://127.0.0.1:${server.port}`
  token = encodeTinkerToken({ apiUrl: base, email: 'test@example.com', keyId: 'test-key', seed: crypto.randomBytes(32) })
})

afterAll(() => {
  server.stop(true)
  fs.rmSync(home, { recursive: true, force: true })
})

beforeEach(() => {
  notes = { 'posts/hi.md': '---\ntitle: Hi there\n---\nhello world', 'draft.md': 'just a draft' }
  published = new Map()
  refuseAsRemote = false
  publicOrigin = null
  requests = []
})

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('TINKER_')) env[k] = v
  return { ...env, HOME: home, USERPROFILE: home, TINKER_TOKEN: token }
}

/** Runs the CLI asynchronously (stdin closed, so not a TTY), letting the fake server keep answering. */
async function cli(...args: string[]) {
  const proc = Bun.spawn([process.execPath, cliEntry, ...args], { cwd: home, env: childEnv(), stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' })
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  return { stdout, stderr, code }
}

const sent = (route: string) => requests.filter((r) => `${r.method} ${r.path}` === route)
const postUrl = (p: string) => `${base}/blog/my-blog/${p.replace(/\.md$/, '')}`

// --- CLI --------------------------------------------------------------------

describe('tinkernote publish', () => {
  test('--yes publishes the note with its frontmatter title and prints the URL', async () => {
    const r = await cli('publish', 'posts/hi.md', '--yes')
    expect(r.code).toBe(0)
    expect(r.stdout).toBe(`published posts/hi.md → ${postUrl('posts/hi.md')}\n`)
    expect(sent('POST /api/blog/publish').map((x) => x.body)).toEqual([
      { path: 'posts/hi.md', title: 'Hi there', content: '---\ntitle: Hi there\n---\nhello world' },
    ])
  })

  test('--title overrides the frontmatter title', async () => {
    expect((await cli('publish', 'posts/hi.md', '--title', 'Custom', '--yes')).code).toBe(0)
    expect(published.get('posts/hi.md')?.title).toBe('Custom')
  })

  test('publishing again replaces the public copy and says so', async () => {
    published.set('posts/hi.md', { content: 'old' })
    const r = await cli('publish', 'posts/hi.md', '--yes')
    expect(r.stdout).toStartWith('updated the public copy of posts/hi.md → ')
    expect(published.get('posts/hi.md')?.content).toContain('hello world')
  })

  test('--json prints the result object', async () => {
    const r = await cli('publish', 'draft.md', '--yes', '--json')
    expect(r.code).toBe(0)
    expect(JSON.parse(r.stdout)).toEqual({ path: 'draft.md', url: postUrl('draft.md'), republished: false, warnings: [] })
  })

  test('without --yes and without a terminal it refuses and publishes nothing', async () => {
    const r = await cli('publish', 'posts/hi.md')
    expect(r.code).toBe(2)
    expect(r.stderr).toContain('NOT end-to-end encrypted')
    expect(r.stderr).toContain('pass --yes')
    expect(sent('POST /api/blog/publish')).toEqual([])
  })

  test('--json without --yes refuses before any request', async () => {
    const r = await cli('publish', 'posts/hi.md', '--json')
    expect(r.code).toBe(2)
    expect(JSON.parse(r.stderr).error).toContain('Pass --yes to publish with --json')
    expect(requests).toEqual([])
  })

  test('a missing note fails with the server message and publishes nothing', async () => {
    const r = await cli('publish', 'nope.md', '--yes')
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('not found')
    expect(sent('POST /api/blog/publish')).toEqual([])
  })

  test('a note over 1 MB is refused with the server message', async () => {
    notes['big.md'] = 'x'.repeat(1_000_001)
    const r = await cli('publish', 'big.md', '--yes')
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('too large to publish')
  })

  test.each([
    [[], 'usage: publish <path>'],
    [['posts/hi.md', '--title'], '--title requires a value'],
  ])('bad arguments %p exit 2 without calling the server', async (args, message) => {
    const r = await cli('publish', ...args)
    expect(r.code).toBe(2)
    expect(r.stderr).toContain(message)
    expect(requests).toEqual([])
  })
})

describe('tinkernote unpublish and published', () => {
  test('unpublish removes a published note', async () => {
    published.set('posts/hi.md', { content: 'x' })
    const r = await cli('unpublish', 'posts/hi.md')
    expect(r.code).toBe(0)
    expect(r.stdout).toBe('unpublished posts/hi.md\n')
    expect(published.has('posts/hi.md')).toBe(false)
  })

  test('unpublishing a note that is not published changes nothing', async () => {
    const r = await cli('unpublish', 'draft.md')
    expect(r.code).toBe(0)
    expect(r.stdout).toBe('draft.md is not published; nothing changed\n')
    expect(sent('POST /api/blog/unpublish')).toEqual([])
  })

  test('published lists notes and URLs, in text and JSON', async () => {
    expect((await cli('published')).stdout).toBe(`nothing is published on ${base}/blog/my-blog\n`)
    published.set('posts/hi.md', { content: 'x' })
    expect((await cli('published')).stdout).toBe(`1 published on ${base}/blog/my-blog\n  posts/hi.md → ${postUrl('posts/hi.md')}\n`)
    expect(JSON.parse((await cli('published', '--json')).stdout).posts).toEqual([{ path: 'posts/hi.md', url: postUrl('posts/hi.md') }])
  })

  test("links use the server's public origin when it sends one, not the address the CLI calls", async () => {
    publicOrigin = 'https://notes.example.org'
    expect((await cli('publish', 'posts/hi.md', '--yes')).stdout).toContain('→ https://notes.example.org/blog/my-blog/posts/hi')
    expect((await cli('published')).stdout).toBe('1 published on https://notes.example.org/blog/my-blog\n  posts/hi.md → https://notes.example.org/blog/my-blog/posts/hi\n')
    expect((await cli('write', 'posts/hi.md', '--content', 'v2')).stdout).toContain('→ https://notes.example.org/blog/my-blog/posts/hi')
  })

  test('is listed in help', async () => {
    const { stdout } = await cli('help')
    for (const s of ['publish <path>', 'unpublish <path>', 'published ']) expect(stdout).toContain(s)
  })
})

describe('tinkernote write keeps a published note public copy fresh', () => {
  test('writing a published note republishes the new text', async () => {
    published.set('posts/hi.md', { content: 'old' })
    const r = await cli('write', 'posts/hi.md', '--content', '---\ntitle: New title\n---\nupdated')
    expect(r.code).toBe(0)
    expect(r.stdout).toBe(`updated posts/hi.md\nalso updated its public copy → ${postUrl('posts/hi.md')}\n`)
    expect(published.get('posts/hi.md')).toEqual({ title: 'New title', content: '---\ntitle: New title\n---\nupdated' })
  })

  test('writing an unpublished note does not publish it', async () => {
    const r = await cli('write', 'draft.md', '--content', 'changed')
    expect(r.stdout).toBe('updated draft.md\n')
    expect(sent('POST /api/blog/publish')).toEqual([])
  })

  test('a new note never checks the publish status', async () => {
    await cli('write', 'fresh.md', '--content', 'new')
    expect(sent('GET /api/blog/status')).toEqual([])
  })

  test('a failed refresh keeps the write and warns on stderr', async () => {
    published.set('posts/hi.md', { content: 'old' })
    refuseAsRemote = true
    const r = await cli('write', 'posts/hi.md', '--content', 'updated')
    expect(r.code).toBe(0)
    expect(notes['posts/hi.md']).toBe('updated')
    expect(r.stderr).toContain('public copy')
  })

  test('--json carries the republish result', async () => {
    published.set('posts/hi.md', { content: 'old' })
    const r = await cli('write', 'posts/hi.md', '--content', 'updated', '--json')
    expect(JSON.parse(r.stdout).republish).toEqual({ url: postUrl('posts/hi.md') })
  })
})

// --- MCP --------------------------------------------------------------------

describe('publishing tools over stdio MCP', () => {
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

  test('the tools are listed, and publish_note says it makes the note public', async () => {
    const { tools } = await client.listTools()
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]))
    for (const n of ['publish_note', 'unpublish_note', 'list_published']) expect(byName[n]).toBeDefined()
    expect(byName.publish_note.description).toContain('PUBLIC ON THE INTERNET')
    expect(byName.publish_note.annotations).toMatchObject({ destructiveHint: true, openWorldHint: true })
    expect(byName.list_published.annotations).toMatchObject({ readOnlyHint: true })
  })

  test('publish_note gives the same text as the CLI', async () => {
    const r = await call('publish_note', { path: 'posts/hi.md' })
    expect(r.isError).toBeUndefined()
    expect(r.content[0].text).toBe(`published posts/hi.md → ${postUrl('posts/hi.md')}`)
    expect(published.get('posts/hi.md')?.title).toBe('Hi there')
  })

  test('unpublish_note and list_published', async () => {
    published.set('posts/hi.md', { content: 'x' })
    expect((await call('list_published', {})).content[0].text).toBe(`1 published on ${base}/blog/my-blog\n  posts/hi.md → ${postUrl('posts/hi.md')}`)
    expect((await call('unpublish_note', { path: 'posts/hi.md' })).content[0].text).toBe('unpublished posts/hi.md')
    expect((await call('unpublish_note', { path: 'posts/hi.md' })).content[0].text).toBe('posts/hi.md is not published; nothing changed')
  })

  test("list_published gives the server's public links", async () => {
    publicOrigin = 'https://notes.example.org'
    published.set('posts/hi.md', { content: 'x' })
    expect((await call('list_published', {})).content[0].text).toBe('1 published on https://notes.example.org/blog/my-blog\n  posts/hi.md → https://notes.example.org/blog/my-blog/posts/hi')
  })

  test('write_note republishes a published note', async () => {
    published.set('posts/hi.md', { content: 'old' })
    const r = await call('write_note', { path: 'posts/hi.md', content: 'fresh text' })
    expect(r.content[0].text).toBe(`updated posts/hi.md\nalso updated its public copy → ${postUrl('posts/hi.md')}`)
    expect(published.get('posts/hi.md')?.content).toBe('fresh text')
  })

  test('a remote-MCP refusal becomes a clear tool error', async () => {
    refuseAsRemote = true
    for (const [name, args] of [['publish_note', { path: 'posts/hi.md' }], ['unpublish_note', { path: 'posts/hi.md' }]] as const) {
      if (name === 'unpublish_note') published.set('posts/hi.md', { content: 'x' })
      const r = await call(name, args)
      expect(r.isError).toBe(true)
      expect(r.content[0].text).toContain('not available through remote MCP')
    }
  })

  test('a missing note is a tool error', async () => {
    const r = await call('publish_note', { path: 'nope.md' })
    expect(r.isError).toBe(true)
    expect(sent('POST /api/blog/publish')).toEqual([])
  })
})
