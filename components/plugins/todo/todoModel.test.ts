import { beforeEach, describe, expect, test } from 'bun:test'
import { MemoryBackend } from '@/lib/backend/MemoryBackend'
import { createPluginNotes, type NotesDeps } from '@/lib/plugins/notes'
import type { PluginContext } from '@/lib/plugins/types'
import { parseTodo, serializeTodo } from '@/connected-lib/src/todo'
import { createTodoModel, type TodoModel } from './todoModel'

let backend: MemoryBackend
let model: TodoModel

function ctxFor(b: MemoryBackend): PluginContext {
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
  }
  return { notes: createPluginNotes(deps) } as unknown as PluginContext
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
