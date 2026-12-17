import { beforeEach, describe, expect, test } from 'bun:test'
import { MemoryBackend } from '@/lib/backend/MemoryBackend'
import { createPluginNotes, type NotesDeps } from '@/lib/plugins/notes'
import type { PluginContext } from '@/lib/plugins/types'
import { parseTodo, serializeTodo } from '@/connected-lib/src/todo'
import { createTodoModel, type TodoModel } from './todoModel'
import { dueBadge } from './todoPlugin'

let backend: MemoryBackend
let model: TodoModel

/** Share links as the host makes them, in memory. */
let sharedLinks: Map<string, string>

function ctxFor(b: MemoryBackend, opts: { canShare?: boolean; home?: string } = {}): PluginContext {
  const deps: NotesDeps = {
    backend: () => b,
    isUnlocked: () => false,
    encrypt: async (p) => p,
    decrypt: async (e) => e,
    openTab: () => undefined,
    refreshTab: () => {},
    closeTab: () => {},
    hasUnsavedLocalEdits: async () => false,
    afterWrite: async () => {},
    afterMove: async () => {},
    afterRemove: async () => {},
    openNote: () => {},
    emit: () => {},
    subscribe: () => () => {},
    shares: {
      create: async (path, plaintext) => {
        if (!plaintext.includes('type: todo')) throw new Error('shared something that is not the note')
        if (!sharedLinks.has(path)) sharedLinks.set(path, `https://example.test/share/${sharedLinks.size + 1}`)
        return sharedLinks.get(path)!
      },
      remove: async (path) => void sharedLinks.delete(path),
      list: async () => [...sharedLinks.keys()],
    },
  }
  return {
    notes: createPluginNotes(deps),
    env: { host: 'web', mode: 'connected', capabilities: opts.canShare === false ? [] : ['publish'], ...(opts.home ? { homeFolder: opts.home } : {}) },
  } as unknown as PluginContext
}

const contentOf = async (path: string) => {
  const res = await backend.read(path)
  if (!res.ok) throw new Error(`cannot read ${path}`)
  return res.data.content
}
const mtimeOf = async (path: string) => {
  const res = await backend.read(path)
  if (!res.ok) throw new Error(`cannot read ${path}`)
  return res.data.mtime
}

const read = async (path: string) => {
  const res = await backend.read(path)
  return res.ok ? parseTodo(path, res.data.content) : null
}

beforeEach(async () => {
  sharedLinks = new Map()
  backend = new MemoryBackend()
  await backend.create('Todos/t-aaaaaa.md', serializeTodo({ title: 'Pay rent', due: '2020-01-01', repeat: 'monthly', tags: ['home'] }))
  await backend.create('Todos/t-bbbbbb.md', serializeTodo({ title: 'Call dentist' }, 'keep me\n'))
  await backend.create('Todos/notes.md', '# not a todo')
  await backend.order.set('Todos', ['t-aaaaaa.md', 't-bbbbbb.md', 'notes.md'])
  model = createTodoModel(ctxFor(backend))
  await model.load()
})

describe('todo model', () => {
  test('loads todos in saved order, skipping other notes', () => {
    expect(model.get().todos.map((t) => t.title)).toEqual(['Pay rent', 'Call dentist'])
    expect(model.get().folderOrder).toEqual(['t-aaaaaa.md', 't-bbbbbb.md', 'notes.md'])
  })

  test('add uses quick-add, a random name, and goes first', async () => {
    const t = await model.add({ text: 'Book flights tomorrow #travel !1' })
    expect(t).toMatchObject({ title: 'Book flights', tags: ['travel'], priority: 1 })
    expect(t!.name).toMatch(/^t-[0-9a-z]{6}\.md$/)
    expect(model.get().todos[0].title).toBe('Book flights')
    expect((await read(t!.path))?.title).toBe('Book flights')
  })

  test('a quick add with no title is refused and shows why', async () => {
    expect(await model.add({ text: '#home !1' })).toBeNull()
    expect(model.get().error).toContain('no title')
  })

  test('complete, then undo; the body survives', async () => {
    const dentist = model.get().todos[1]
    await model.complete(dentist)
    expect((await read(dentist.path))?.status).toBe('done')
    expect(model.get().undo?.label).toContain('Call dentist')
    await model.get().undo!.run()
    const back = await read(dentist.path)
    expect(back?.status).toBe('open')
    expect(back?.completed).toBeUndefined()
    expect(back?.body).toBe('\nkeep me\n')
  })

  test('completing a repeating todo moves its due date and keeps it open', async () => {
    const rent = model.get().todos[0]
    await model.complete(rent)
    const after = await read(rent.path)
    expect(after?.status).toBe('open')
    expect(after!.due! > '2020-01-01').toBe(true)
  })

  test('reorder writes the folder order', async () => {
    const [rent, dentist] = model.get().todos
    await model.reorder(rent, dentist)
    expect(model.get().todos.map((t) => t.title)).toEqual(['Call dentist', 'Pay rent'])
    expect((await backend.order.get()).ok && (await backend.order.get() as { data: { ordering: Record<string, string[]> } }).data.ordering.Todos).toEqual(['t-bbbbbb.md', 't-aaaaaa.md', 'notes.md'])
  })

  test('archiveDone moves done todos to Todos/Archive', async () => {
    await model.complete(model.get().todos[1])
    expect(await model.archiveDone()).toBe(1)
    expect(await read('Todos/Archive/t-bbbbbb.md')).not.toBeNull()
    expect(model.get().todos.map((t) => t.title)).toEqual(['Pay rent'])
  })

  test('two quick edits to one todo both land, one write at a time', async () => {
    const real = backend.update.bind(backend)
    let inFlight = 0
    let overlapped = false
    backend.update = async (...args) => {
      if (++inFlight > 1) overlapped = true
      await new Promise((r) => setTimeout(r, 20))
      try {
        return await real(...args)
      } finally {
        inFlight--
      }
    }
    const dentist = model.get().todos[1]
    await Promise.all([model.update(dentist, { priority: 1 }), model.update(dentist, { tags: ['health'] })])
    const after = await read(dentist.path)
    expect(after).toMatchObject({ priority: 1, tags: ['health'] })
    expect(overlapped).toBe(false)
    expect(model.get().todos[1]).toMatchObject({ priority: 1, tags: ['health'] })
  })

  test('setBody replaces the details and steps, keeping the fields; a field edit keeps the body', async () => {
    const dentist = model.get().todos[1]
    await model.setBody(dentist, 'Ask about the bill.\n\n- [x] Find the number\n- [ ] Call')
    let saved = await contentOf(dentist.path)
    expect(saved).toContain('title: Call dentist')
    expect(saved.endsWith('\nAsk about the bill.\n\n- [x] Find the number\n- [ ] Call\n')).toBe(true)
    expect(model.get().todos[1].subtasks).toEqual({ done: 1, total: 2 })
    await model.update(model.get().todos[1], { priority: 2 })
    saved = await contentOf(dentist.path)
    expect(saved).toContain('priority: 2')
    expect(saved).toContain('- [ ] Call')
    // An unchanged body writes nothing.
    const before = await mtimeOf(dentist.path)
    await model.setBody(model.get().todos[1], 'Ask about the bill.\n\n- [x] Find the number\n- [ ] Call')
    expect(await mtimeOf(dentist.path)).toBe(before)
  })

  test('toggleStep ticks one step from the resting card', async () => {
    const t = model.get().todos[0]
    await model.setBody(t, 'Notes\n\n- [ ] One\n- [ ] Two')
    expect(await model.toggleStep(model.get().todos[0], 1)).toBe(false)
    expect(await contentOf(t.path)).toContain('- [ ] One\n- [x] Two')
    expect(model.get().todos[0].subtasks).toEqual({ done: 1, total: 2 })
  })

  test('ticking the last open step completes the todo; undo and unticking reopen it', async () => {
    const t = model.get().todos.find((x) => !x.repeat)!
    await model.setBody(t, '- [x] One\n- [ ] Two')
    const find = () => model.get().todos.find((x) => x.path === t.path)!
    expect(await model.toggleStep(find(), 1)).toBe(true)
    expect(find().status).toBe('done')
    expect(await contentOf(t.path)).toContain('- [x] One\n- [x] Two')
    expect(model.get().undo?.label).toBe(`All steps done: ${t.title}`)
    await model.get().undo!.run()
    expect(find().status).toBe('open')
    expect(find().subtasks).toEqual({ done: 2, total: 2 })
    // A done todo with a step unticked is open again.
    await model.complete(find())
    expect(find().status).toBe('done')
    expect(await model.toggleStep(find(), 0)).toBe(false)
    expect(find().status).toBe('open')
    // The open card sends its whole body: the same rule.
    expect(await model.tickSteps(find(), '- [x] One\n- [x] Two')).toBe(true)
    expect(find().status).toBe('done')
  })

  test('a repeating todo whose steps are all ticked moves to its next date, steps unticked', async () => {
    const t = model.get().todos.find((x) => x.repeat && x.due)!
    await model.setBody(t, '- [ ] Water')
    const before = t.due
    expect(await model.toggleStep(model.get().todos.find((x) => x.path === t.path)!, 0)).toBe(true)
    const after = model.get().todos.find((x) => x.path === t.path)!
    expect(after.status).toBe('open')
    expect(after.due).not.toBe(before)
    expect(await contentOf(t.path)).toContain('- [ ] Water')
  })

  test('the open card keeps sub-steps and bullets when it ticks or saves', async () => {
    const t = model.get().todos.find((x) => !x.repeat)!
    const body = '- [ ] Main\n  - [ ] Sub A\n  * [ ] Sub B'
    await model.setBody(t, body)
    const find = () => model.get().todos.find((x) => x.path === t.path)!
    expect(await model.tickSteps(find(), body.replace('  - [ ] Sub A', '  - [x] Sub A'))).toBe(false)
    expect(await contentOf(t.path)).toContain('- [ ] Main\n  - [x] Sub A\n  * [ ] Sub B')
  })

  test('Done on a repeating todo unticks its steps for the next round; undo puts the ticks back', async () => {
    const t = model.get().todos.find((x) => x.repeat && x.due)!
    await model.setBody(t, '- [x] Water\n- [x] Feed')
    const find = () => model.get().todos.find((x) => x.path === t.path)!
    await model.complete(find())
    expect(find().subtasks).toEqual({ done: 0, total: 2 })
    expect(find().due).not.toBe(t.due)
    await model.get().undo!.run()
    expect(find().subtasks).toEqual({ done: 2, total: 2 })
    expect(find().due).toBe(t.due)
  })

  test('a tick from a stale board lands on the step it showed, or is refused', async () => {
    const t = model.get().todos.find((x) => !x.repeat)!
    await model.setBody(t, '- [ ] A\n- [ ] B')
    const stale = model.get().todos.find((x) => x.path === t.path)!
    // Elsewhere (the CLI, another device) a step goes in at the top; the board hasn't reloaded.
    const raw = await contentOf(t.path)
    await backend.update(t.path, raw.replace('- [ ] A', '- [ ] Z\n- [ ] A'))
    expect(await model.toggleStep(stale, 1)).toBe(false) // B, as shown
    expect(await contentOf(t.path)).toContain('- [ ] Z\n- [ ] A\n- [x] B')
    // A step that is gone now: refused, nothing written.
    await backend.update(t.path, (await contentOf(t.path)).replace('- [ ] A\n', ''))
    const before = await contentOf(t.path)
    await model.toggleStep(stale, 0) // "A", which no longer exists
    expect(model.get().error).toContain('changed since they were shown')
    expect(await contentOf(t.path)).toBe(before)
  })

  test('in a workspace of several folders the todos live in the first folder', async () => {
    const b = new MemoryBackend()
    await b.create('Work/Todos/t-cccccc.md', serializeTodo({ title: 'In Work' }))
    const m = createTodoModel(ctxFor(b, { home: 'Work' }))
    expect(m.folder).toBe('Work/Todos')
    await m.load()
    expect(m.get().todos.map((x) => x.path)).toEqual(['Work/Todos/t-cccccc.md'])
    const added = await m.add({ title: 'Second' })
    expect(added?.path.startsWith('Work/Todos/t-')).toBe(true)
  })

  test('share makes a link (the same one again), knows links made elsewhere, and unshare removes it', async () => {
    const rent = model.get().todos[0]
    sharedLinks.set('Todos/t-bbbbbb.md', 'https://example.test/share/earlier')
    model = createTodoModel(ctxFor(backend))
    await model.load()
    await new Promise((r) => setTimeout(r, 0))
    expect(model.canShare).toBe(true)
    expect(model.get().shared).toEqual({ 'Todos/t-bbbbbb.md': true })
    const url = await model.share(rent)
    expect(url).toBe('https://example.test/share/2')
    expect(await model.share(rent)).toBe(url)
    expect(model.get().shared[rent.path]).toBe(url!)
    await model.unshare(rent)
    expect(model.get().shared[rent.path]).toBeUndefined()
    expect(sharedLinks.has(rent.path)).toBe(false)
  })

  test('without a server that shares, the board offers no links', async () => {
    const m = createTodoModel(ctxFor(backend, { canShare: false }))
    await m.load()
    expect(m.canShare).toBe(false)
    expect(m.get().shared).toEqual({})
  })

  test('a note that cannot be read is skipped and named, not the whole board', async () => {
    const real = backend.read.bind(backend)
    backend.read = async (path, ...rest) => (path === 'Todos/t-bbbbbb.md' ? { ok: false, status: 500, code: 'server', error: 'bad envelope', body: {} } : real(path, ...rest))
    model = createTodoModel(ctxFor(backend))
    await model.load()
    expect(model.get().todos.map((t) => t.title)).toEqual(['Pay rent'])
    expect(model.get().loadError).toBeNull()
    expect(model.get().error).toContain('Todos/t-bbbbbb.md')
  })

  test('a failed write rolls back and reports the error', async () => {
    backend.update = async () => ({ ok: false, status: 500, code: 'server', error: 'disk full', body: {} })
    const dentist = model.get().todos[1]
    await model.update(dentist, { title: 'Call the dentist' })
    expect(model.get().todos[1].title).toBe('Call dentist')
    expect(model.get().error).toBe('disk full')
  })
})

describe('dueBadge', () => {
  const now = new Date(2026, 11, 16, 10, 0)
  test('red when any is late, accent when only due soon, none when nothing is', () => {
    expect(dueBadge([{ due: '2026-12-15', status: 'open' }, { due: '2026-12-16T20:00', status: 'open' }], now)).toEqual({
      count: 2,
      tone: 'danger',
      label: '2 todos due within a day, 1 late',
    })
    expect(dueBadge([{ due: '2026-12-16T20:00', status: 'open' }], now)).toEqual({ count: 1, tone: 'accent', label: '1 todo due within a day' })
    expect(dueBadge([{ due: '2026-12-20', status: 'open' }], now)).toBeNull()
  })
})
