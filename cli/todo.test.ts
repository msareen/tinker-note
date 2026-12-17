/**
 * Interaction tests for todos: the real `tinkernote todo` command and the real
 * `tinkernote mcp` todo tools, each run as a child process from source against
 * a small fake tinker-note server that keeps notes and folder orders in memory
 * (a plaintext vault: `GET /api/vault` is a 404). Both front ends share
 * `connected-lib/src/todoVault.ts`, so the same inputs must give the same files.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { encodeTinkerToken } from '../connected-lib/src/api.js'
import { parseTodo, serializeTodo } from '../connected-lib/src/todo.js'

const cliEntry = path.join(import.meta.dir, 'tinker-note-cli.ts')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tinkernote-todo-'))

// --- fake server ------------------------------------------------------------

type Node = { name: string; type: 'file' | 'folder'; path: string; mtime?: number; children?: Node[] }

let files: Map<string, string>
let saved: Record<string, string[]>
let recycled: string[]
let requests: { method: string; path: string; body?: unknown }[]

const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')

function buildTree(folder: string): Node[] {
  const names = new Set<string>()
  for (const p of files.keys()) {
    if (folder && !p.startsWith(folder + '/')) continue
    const rest = folder ? p.slice(folder.length + 1) : p
    names.add(rest.split('/')[0])
  }
  const alpha = [...names].sort()
  const order = saved[folder]
  const sorted = order ? [...alpha.filter((n) => order.includes(n)).sort((a, b) => order.indexOf(a) - order.indexOf(b)), ...alpha.filter((n) => !order.includes(n))] : alpha
  return sorted.map((name) => {
    const p = folder ? `${folder}/${name}` : name
    return files.has(p) ? { name, type: 'file', path: p, mtime: 1 } : { name, type: 'folder', path: p, children: buildTree(p) }
  })
}

let server: ReturnType<typeof Bun.serve>
let token = ''

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      const body = req.method === 'POST' || req.method === 'PUT' ? await req.json() : undefined
      requests.push({ method: req.method, path: url.pathname, body })
      const b = body as Record<string, unknown> | undefined
      if (url.pathname === '/api/vault') return Response.json({ error: 'no vault' }, { status: 404 })
      if (url.pathname === '/api/files') {
        const p = url.searchParams.get('path')
        if (req.method === 'GET' && !p) return Response.json({ tree: buildTree(''), cachedAt: 0 })
        if (req.method === 'GET') return files.has(p!) ? Response.json({ path: p, content: files.get(p!), mtime: 1 }) : Response.json({ error: 'not found' }, { status: 404 })
        if (req.method === 'POST') {
          if (files.has(b!.path as string)) return Response.json({ error: 'File already exists' }, { status: 409 })
          files.set(b!.path as string, b!.content as string)
          return Response.json({ ok: true, path: b!.path, content: b!.content })
        }
        if (req.method === 'PUT') {
          files.set(b!.path as string, b!.content as string)
          return Response.json({ ok: true, mtime: 2 })
        }
        if (req.method === 'DELETE') {
          if (!files.delete(p!)) return Response.json({ error: 'not found' }, { status: 404 })
          recycled.push(p!)
          return Response.json({ ok: true })
        }
      }
      if (url.pathname === '/api/files/rename' && req.method === 'POST') {
        const { oldPath, newPath } = b as { oldPath: string; newPath: string }
        if (files.has(newPath)) return Response.json({ error: 'File already exists' }, { status: 409 })
        files.set(newPath, files.get(oldPath)!)
        files.delete(oldPath)
        return Response.json({ ok: true })
      }
      if (url.pathname === '/api/order' && req.method === 'PUT') {
        saved[b!.folderPath as string] = b!.order as string[]
        return Response.json({ ok: true })
      }
      return Response.json({ error: 'not found' }, { status: 404 })
    },
  })
  token = encodeTinkerToken({ apiUrl: `http://127.0.0.1:${server.port}`, email: 'test@example.com', keyId: 'test-key', seed: crypto.randomBytes(32) })
})

afterAll(() => {
  server.stop(true)
  fs.rmSync(home, { recursive: true, force: true })
})

/** Three todos and a normal note. Manual order: rent, dentist, done-one. */
function seed() {
  files = new Map([
    ['Todos/t-aaaaaa.md', serializeTodo({ title: 'Pay rent', due: '2020-01-01', priority: 1, tags: ['home', 'money'], created: '2026-01-01T00:00:00.000Z' })],
    ['Todos/t-bbbbbb.md', serializeTodo({ title: 'Call dentist', tags: ['health'], created: '2026-01-02T00:00:00.000Z' }, '- [x] find number\n- [ ] call\n')],
    ['Todos/t-cccccc.md', serializeTodo({ title: 'Old thing', status: 'done', completed: '2026-01-03T00:00:00.000Z' })],
    ['Todos/readme.md', '# not a todo\n'],
    ['notes/idea.md', '# idea\n'],
  ])
  saved = { Todos: ['t-aaaaaa.md', 't-bbbbbb.md', 't-cccccc.md', 'readme.md'] }
  recycled = []
  requests = []
}

beforeEach(seed)

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('TINKER_')) env[k] = v
  return { ...env, HOME: home, USERPROFILE: home, TINKER_TOKEN: token }
}

async function cli(...args: string[]) {
  const proc = Bun.spawn([process.execPath, cliEntry, ...args], { cwd: home, env: childEnv(), stdout: 'pipe', stderr: 'pipe' })
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  return { stdout, stderr, code }
}

const todoAt = (p: string) => parseTodo(p, files.get(p)!)!
const newTodoPath = () => [...files.keys()].find((p) => /^Todos\/t-[0-9a-z]{6}\.md$/.test(p) && !['Todos/t-aaaaaa.md', 'Todos/t-bbbbbb.md', 'Todos/t-cccccc.md'].includes(p))!

// --- CLI --------------------------------------------------------------------

describe('tinkernote todo', () => {
  test('ls: open todos, most urgent first, non-todo notes skipped', async () => {
    const r = await cli('todo', 'ls')
    expect(r.code).toBe(0)
    const lines = r.stdout.trim().split('\n')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatch(/^1\. \[ \] Pay rent · \d+d overdue · !1 · #home #money {2}\(aaaaaa\)$/)
    expect(lines[1]).toBe('2. [ ] Call dentist · #health · 1/2 subtasks  (bbbbbb)')
  })

  test('ls --json, --done, --all and tag filters', async () => {
    const json = JSON.parse((await cli('todo', 'ls', '--json')).stdout)
    expect(json.map((t: { id: string }) => t.id)).toEqual(['aaaaaa', 'bbbbbb'])
    expect(json[0]).toMatchObject({ title: 'Pay rent', urgency: 'overdue', priority: 1, tags: ['home', 'money'] })
    expect((await cli('todo', '--done')).stdout).toContain('Old thing')
    expect((await cli('todo', 'ls', '--all')).stdout.trim().split('\n')).toHaveLength(3)
    expect((await cli('todo', 'ls', '--tag', 'health')).stdout).not.toContain('Pay rent')
    expect((await cli('todo', 'ls', '--tag', 'home,health', '--all-tags')).stdout).toBe('No todos match\n')
    expect((await cli('todo', 'ls', '--tag', 'home', '--tag', 'health')).stdout.trim().split('\n')).toHaveLength(2)
  })

  test('add: quick-add text, explicit flags, a random name, placed at the top', async () => {
    const r = await cli('todo', 'add', 'Water plants every 3 days #home ~10m', '--priority', '2', '--note', '- [ ] fern')
    expect(r.code).toBe(0)
    const p = newTodoPath()
    expect(p).toBeDefined()
    const t = todoAt(p)
    expect(t).toMatchObject({ title: 'Water plants', repeat: 'every 3 days', tags: ['home'], estimate: '10m', priority: 2, status: 'open', subtasks: { done: 0, total: 1 } })
    expect(t.due).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(saved.Todos[0]).toBe(path.basename(p))
    expect(r.stdout).toStartWith('added [ ] Water plants')
    // The title never reaches a file name or the order file.
    expect(JSON.stringify(saved)).not.toContain('Water')
  })

  test('add with nothing left for a title is refused', async () => {
    const r = await cli('todo', 'add', '#home !1 tomorrow')
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('leaves no title')
  })

  test('edit by title prefix: due phrase, tags, clear priority, snooze', async () => {
    const r = await cli('todo', 'edit', 'pay', '--due', '2030-05-01T09:30', '--add-tag', 'urgent', '--remove-tag', 'money', '--priority', 'none', '--snooze', '2030-04-30')
    expect(r.code).toBe(0)
    const t = todoAt('Todos/t-aaaaaa.md')
    expect(t).toMatchObject({ due: '2030-05-01T09:30', tags: ['home', 'urgent'], snoozed: '2030-04-30' })
    expect(t.priority).toBeUndefined()
  })

  test('edit keeps the body and unknown frontmatter', async () => {
    files.set('Todos/t-bbbbbb.md', files.get('Todos/t-bbbbbb.md')!.replace('status: open', 'status: open\nowner: sam'))
    await cli('todo', 'edit', 'bbbbbb', '--title', 'Call the dentist')
    const content = files.get('Todos/t-bbbbbb.md')!
    expect(content).toContain('owner: sam')
    expect(content).toEndWith('- [x] find number\n- [ ] call\n')
  })

  test('done, then reopen; a repeating todo moves on instead', async () => {
    expect((await cli('todo', 'done', 'call')).code).toBe(0)
    expect(todoAt('Todos/t-bbbbbb.md').status).toBe('done')
    expect((await cli('todo', 'reopen', 'call')).code).toBe(0)
    expect(todoAt('Todos/t-bbbbbb.md')).toMatchObject({ status: 'open' })
    expect(todoAt('Todos/t-bbbbbb.md').completed).toBeUndefined()

    await cli('todo', 'edit', 'pay', '--repeat', 'monthly')
    const r = await cli('todo', 'done', 'pay', '--json')
    const out = JSON.parse(r.stdout)
    expect(out).toMatchObject({ status: 'open', repeated: true })
    expect(out.nextDue > '2020-01-01').toBe(true)
    expect(todoAt('Todos/t-aaaaaa.md').due).toBe(out.nextDue)
  })

  test('done on a repeating todo unticks its steps for the next round', async () => {
    await cli('todo', 'edit', 'call', '--repeat', 'weekly', '--due', '2026-01-05')
    await cli('todo', 'step', 'call', '--check', '2')
    // Ticking the last step already moved it on; tick both again and use done instead.
    await cli('todo', 'step', 'call', '--check', '1')
    expect(todoAt('Todos/t-bbbbbb.md').subtasks).toEqual({ done: 1, total: 2 })
    await cli('todo', 'done', 'call')
    expect(todoAt('Todos/t-bbbbbb.md')).toMatchObject({ status: 'open', subtasks: { done: 0, total: 2 } })
    expect(files.get('Todos/t-bbbbbb.md')).toContain('- [ ] find number\n- [ ] call')
  })

  test('show lists the details and numbered steps', async () => {
    const r = await cli('todo', 'show', 'call')
    expect(r.code).toBe(0)
    expect(r.stdout).toContain('Steps:\n  1. [x] find number\n  2. [ ] call')
    const json = JSON.parse((await cli('todo', 'show', 'call', '--json')).stdout)
    expect(json.steps).toEqual([
      { n: 1, done: true, text: 'find number' },
      { n: 2, done: false, text: 'call' },
    ])
  })

  test('step: add, uncheck, remove; ticking the last open step completes the todo, unticking reopens', async () => {
    let r = await cli('todo', 'step', 'call', '--add', 'book a slot')
    expect(r.code).toBe(0)
    expect(files.get('Todos/t-bbbbbb.md')).toEndWith('- [x] find number\n- [ ] call\n- [ ] book a slot\n')
    await cli('todo', 'step', 'call', '--rm', '3')
    await cli('todo', 'step', 'call', '--uncheck', '1')
    expect(todoAt('Todos/t-bbbbbb.md').subtasks).toEqual({ done: 0, total: 2 })
    await cli('todo', 'step', 'call', '--check', '1')
    r = await cli('todo', 'step', 'call', '--check', '2', '--json')
    expect(JSON.parse(r.stdout)).toMatchObject({ completed: true, status: 'done' })
    expect(todoAt('Todos/t-bbbbbb.md').status).toBe('done')
    r = await cli('todo', 'step', 'call', '--uncheck', '2')
    expect(r.stdout).toContain('the todo is open again')
    expect(todoAt('Todos/t-bbbbbb.md').status).toBe('open')
  })

  test('step refusals', async () => {
    expect((await cli('todo', 'step', 'call', '--check', '9')).stderr).toContain('No step 9: "Call dentist" has 2 steps')
    expect((await cli('todo', 'step', 'pay', '--check', '1')).stderr).toContain('"Pay rent" has no steps')
    expect((await cli('todo', 'step', 'call')).code).toBe(2)
    expect((await cli('todo', 'step', 'call', '--check', '0')).code).toBe(2)
  })

  test('an ambiguous or unknown reference is refused with the candidates', async () => {
    files.set('Todos/t-dddddd.md', serializeTodo({ title: 'Pay tax' }))
    const r = await cli('todo', 'done', 'pay')
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('matches 2 todos')
    expect(r.stderr).toContain('aaaaaa  Pay rent')
    expect((await cli('todo', 'done', 'nothing-like-it')).stderr).toContain('No todo matches')
  })

  test('reorder counts open todos and keeps the rest of the folder', async () => {
    const r = await cli('todo', 'reorder', 'call', '--top')
    expect(r.code).toBe(0)
    expect(saved.Todos).toEqual(['t-bbbbbb.md', 't-aaaaaa.md', 't-cccccc.md', 'readme.md'])
    expect(r.stdout).toBe('moved "Call dentist" to position 1\n1. [ ] Call dentist · #health · 1/2 subtasks  (bbbbbb)\n' + r.stdout.split('\n')[2] + '\n')
    expect((await cli('todo', 'reorder', 'call', '--after', 'pay')).code).toBe(0)
    expect(saved.Todos.slice(0, 2)).toEqual(['t-aaaaaa.md', 't-bbbbbb.md'])
  })

  test('rm recycles; archive moves done todos', async () => {
    expect((await cli('todo', 'rm', 'call')).code).toBe(0)
    expect(recycled).toEqual(['Todos/t-bbbbbb.md'])
    const r = await cli('todo', 'archive')
    expect(r.stdout).toContain('archived 1 done todo to Todos/Archive/')
    expect(files.has('Todos/Archive/t-cccccc.md')).toBe(true)
    expect(files.has('Todos/t-cccccc.md')).toBe(false)
  })

  test('tags', async () => {
    expect((await cli('todo', 'tags')).stdout).toBe('#health  1\n#home  1\n#money  1\n')
  })

  test.each([
    [['bogus'], 2, 'unknown todo command'],
    [['ls', '--sort', 'random'], 2, '--sort must be one of'],
    [['edit', 'pay'], 2, 'usage: todo edit'],
    [['edit', 'pay', '--due', 'whenever'], 1, 'Not a due date'],
    [['reorder', 'pay'], 2, 'exactly one of'],
    [['done'], 2, 'usage: todo done'],
  ])('bad arguments %p', async (args, code, message) => {
    const r = await cli('todo', ...args)
    expect(r.code).toBe(code)
    expect(r.stderr).toContain(message)
  })

  test('is listed in help', async () => {
    expect((await cli('help')).stdout).toContain('todo add <text>')
  })
})

// --- MCP --------------------------------------------------------------------

describe('todo tools over stdio MCP', () => {
  let client: Client

  beforeAll(async () => {
    const transport = new StdioClientTransport({ command: process.execPath, args: [cliEntry, 'mcp'], cwd: home, env: childEnv(), stderr: 'ignore' })
    client = new Client({ name: 'test', version: '0.0.0' })
    await client.connect(transport)
  }, 30_000)

  afterAll(async () => {
    await client?.close()
  })

  async function call(name: string, args: Record<string, unknown> = {}) {
    return (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] }
  }

  test('every todo tool is registered', async () => {
    const names = (await client.listTools()).tools.map((t) => t.name)
    for (const n of ['list_todos', 'add_todo', 'update_todo', 'complete_todo', 'delete_todo', 'reorder_todo', 'archive_todos', 'list_todo_tags', 'get_todo', 'edit_todo_step']) expect(names).toContain(n)
  })

  test('list_todos returns the same JSON as `todo ls --json`', async () => {
    const viaMcp = JSON.parse((await call('list_todos', { tags: ['home', 'health'] })).content[0].text)
    const viaCli = JSON.parse((await cli('todo', 'ls', '--tag', 'home,health', '--json')).stdout)
    expect(viaMcp).toEqual(viaCli)
  })

  test('add_todo with quick-add text', async () => {
    const r = await call('add_todo', { text: 'Book flights next fri #travel !1' })
    expect(r.isError).toBeUndefined()
    const t = todoAt(newTodoPath())
    expect(t).toMatchObject({ title: 'Book flights', tags: ['travel'], priority: 1 })
  })

  test('update_todo: status done completes; null clears', async () => {
    let r = await call('update_todo', { todo: 'aaaaaa', priority: null, add_tags: ['x'] })
    expect(r.isError).toBeUndefined()
    expect(todoAt('Todos/t-aaaaaa.md')).toMatchObject({ tags: ['home', 'money', 'x'] })
    expect(todoAt('Todos/t-aaaaaa.md').priority).toBeUndefined()
    r = await call('update_todo', { todo: 'Call', status: 'done' })
    expect(todoAt('Todos/t-bbbbbb.md').status).toBe('done')
  })

  test('get_todo and edit_todo_step match `todo show` / `todo step` (parity)', async () => {
    const viaMcp = JSON.parse((await call('get_todo', { todo: 'call' })).content[0].text)
    expect(viaMcp).toEqual(JSON.parse((await cli('todo', 'show', 'call', '--json')).stdout))
    const r = JSON.parse((await call('edit_todo_step', { todo: 'call', action: 'check', step: 2 })).content[0].text)
    expect(r).toMatchObject({ completed: true, status: 'done', message: '"Call dentist": 2/2 steps done; all done, so the todo is done' })
    expect((await call('edit_todo_step', { todo: 'call', action: 'check', step: 5 })).content[0].text).toContain('No step 5')
    expect((await call('edit_todo_step', { todo: 'call', action: 'add' })).isError).toBe(true)
    const added = JSON.parse((await call('edit_todo_step', { todo: 'call', action: 'add', text: 'pay deposit' })).content[0].text)
    expect(added.steps.at(-1)).toEqual({ n: 3, done: false, text: 'pay deposit' })
    expect(added).toMatchObject({ reopened: true, status: 'open' })
  })

  test('update_todo status "done" on a repeating todo unticks its steps, as complete_todo does', async () => {
    await call('update_todo', { todo: 'call', repeat: 'weekly', due: '2026-01-05' })
    expect(todoAt('Todos/t-bbbbbb.md').subtasks).toEqual({ done: 1, total: 2 })
    await call('update_todo', { todo: 'call', status: 'done' })
    expect(todoAt('Todos/t-bbbbbb.md')).toMatchObject({ status: 'open', subtasks: { done: 0, total: 2 } })
    await call('edit_todo_step', { todo: 'call', action: 'check', step: 1 })
    await call('complete_todo', { todo: 'call' })
    expect(todoAt('Todos/t-bbbbbb.md').subtasks).toEqual({ done: 0, total: 2 })
  })

  test('refusals come back as tool errors', async () => {
    expect((await call('complete_todo', { todo: 'nope' })).content[0].text).toContain('No todo matches')
    expect((await call('update_todo', { todo: 'pay' })).isError).toBe(true)
    expect((await call('reorder_todo', { todo: 'pay' })).isError).toBe(true)
    expect((await call('add_todo', {})).isError).toBe(true)
  })

  test('reorder_todo, delete_todo, archive_todos, list_todo_tags', async () => {
    expect((await call('reorder_todo', { todo: 'call', position: 1 })).content[0].text).toStartWith('moved "Call dentist" to position 1')
    expect(saved.Todos[0]).toBe('t-bbbbbb.md')
    await call('delete_todo', { todo: 'call' })
    expect(recycled).toEqual(['Todos/t-bbbbbb.md'])
    expect((await call('archive_todos')).content[0].text).toContain('archived 1')
    expect(JSON.parse((await call('list_todo_tags')).content[0].text)).toEqual([
      { tag: 'home', count: 1 },
      { tag: 'money', count: 1 },
    ])
  })
})
