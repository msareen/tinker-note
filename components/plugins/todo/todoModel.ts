import { create } from 'zustand'
import type { PluginContext } from '@/lib/plugins/types'
import {
  REOPEN_PATCH,
  TODO_ARCHIVE_FOLDER,
  TODO_FOLDER,
  TodoError,
  addFields,
  completionPatch,
  newTodoName,
  parseTodo,
  serializeTodo,
  setTodoBody,
  updateTodoContent,
  type AddTodoInput,
  type Todo,
  type TodoPatch,
} from '@/connected-lib/src/todo'

/**
 * The Todo board's state and actions. All I/O goes through `ctx.notes` (encrypted for us in an
 * encrypted vault), and the note format, ordering rules and recurrence come from the code the CLI
 * and MCP share (`connected-lib/src/todo.ts`), so every front end writes the same files.
 *
 * Changes are applied optimistically and rolled back with an error if the write fails.
 */

export interface UndoAction {
  label: string
  run: () => Promise<void>
}

export interface TodoModelState {
  todos: Todo[]
  /** The `Todos` folder's full listing (names, incl. `Archive` and non-todo notes), in saved order. */
  folderOrder: string[]
  loaded: boolean
  loading: boolean
  /** A load failure (locked vault, offline…), shown instead of the board. */
  loadError: string | null
  /** The last failed action, shown as a dismissable message. */
  error: string | null
  undo: UndoAction | null
  /** Ticks every minute so countdowns and urgency stay current. */
  now: number
}

export interface TodoModel {
  use: <T>(selector: (s: TodoModelState) => T) => T
  get: () => TodoModelState
  load: () => Promise<void>
  /** Re-load soon (coalesces bursts of change events). */
  reloadSoon: () => void
  add: (input: AddTodoInput & { note?: string }) => Promise<Todo | null>
  update: (todo: Todo, patch: TodoPatch) => Promise<void>
  /** Replaces the note's body (details and `- [ ]` steps), keeping its frontmatter. */
  setBody: (todo: Todo, body: string) => Promise<void>
  complete: (todo: Todo) => Promise<void>
  reopen: (todo: Todo) => Promise<void>
  remove: (todo: Todo) => Promise<void>
  /** Moves `dragged` next to `target` in the manual order (after it when moving down, before when moving up). */
  reorder: (dragged: Todo, target: Todo) => Promise<void>
  archiveDone: () => Promise<number>
  open: (todo: Todo) => void
  clearError: () => void
  clearUndo: () => void
  tick: () => void
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await fn(items[i])
      }
    }),
  )
  return out
}

export function createTodoModel(ctx: PluginContext): TodoModel {
  const store = create<TodoModelState>(() => ({
    todos: [],
    folderOrder: [],
    loaded: false,
    loading: false,
    loadError: null,
    error: null,
    undo: null,
    now: Date.now(),
  }))
  const get = store.getState
  const set = store.setState
  let loadSeq = 0
  let reloadTimer: ReturnType<typeof setTimeout> | null = null
  let undoTimer: ReturnType<typeof setTimeout> | null = null
  /** Writes in flight: a reload started meanwhile would show the old state, so it waits. */
  let pending = 0

  const fail = (err: unknown) => set({ error: message(err) })

  /**
   * Writes to one todo run one at a time, each after the last has finished: two quick edits (a
   * priority, then a tag) must each start from the note as the other left it, or one is lost; and
   * the server does not order two simultaneous writes to one file.
   */
  const queues = new Map<string, Promise<unknown>>()
  function serial<T>(path: string, fn: () => Promise<T>): Promise<T> {
    const run = (queues.get(path) ?? Promise.resolve()).then(fn, fn)
    const tail = run.catch(() => undefined)
    queues.set(path, tail)
    void tail.then(() => queues.get(path) === tail && queues.delete(path))
    return run
  }

  function offerUndo(undo: UndoAction) {
    if (undoTimer) clearTimeout(undoTimer)
    set({ undo })
    undoTimer = setTimeout(() => set({ undo: null }), 6000)
  }

  async function load(): Promise<void> {
    const seq = ++loadSeq
    set({ loading: true })
    try {
      const entries = await ctx.notes.list(TODO_FOLDER)
      const files = entries.filter((e) => e.type === 'file' && /\.md$/i.test(e.name))
      const unreadable: string[] = []
      const read = await mapLimit(files, 6, async (e) => {
        try {
          return parseTodo(e.path, (await ctx.notes.read(e.path)).content, e.mtime)
        } catch (err) {
          const code = (err as { code?: string }).code
          if (code === 'not-found') return null
          // The vault or the connection: nothing else would read either.
          if (code === 'locked' || code === 'offline' || code === 'vault-changed' || code === 'permission' || code === 'unavailable') throw err
          // One damaged note must not hide the others.
          unreadable.push(e.name)
          return null
        }
      })
      if (seq !== loadSeq || pending > 0) return
      set({ todos: read.filter((t): t is Todo => t !== null), folderOrder: entries.map((e) => e.name), loaded: true, loadError: null })
      if (unreadable.length) {
        set({ error: `${unreadable.length === 1 ? 'A todo' : `${unreadable.length} todos`} could not be read: ${unreadable.map((n) => `${TODO_FOLDER}/${n}`).join(', ')}` })
      }
    } catch (err) {
      if (seq === loadSeq) set({ loadError: message(err), loaded: true })
    } finally {
      if (seq === loadSeq) set({ loading: false })
    }
  }

  function reloadSoon() {
    if (reloadTimer) clearTimeout(reloadTimer)
    reloadTimer = setTimeout(() => {
      reloadTimer = null
      if (pending > 0) return reloadSoon()
      void load()
    }, 250)
  }

  /** Runs a write with an optimistic state, rolling back on failure. */
  async function optimistic(next: Partial<TodoModelState>, write: () => Promise<void>): Promise<boolean> {
    const before = { todos: get().todos, folderOrder: get().folderOrder }
    set(next)
    pending++
    try {
      await write()
      return true
    } catch (err) {
      set(before)
      fail(err)
      return false
    } finally {
      pending--
    }
  }

  const replace = (todo: Todo) => get().todos.map((t) => (t.path === todo.path ? todo : t))

  function patchTodo(todo: Todo, patch: TodoPatch): Promise<boolean> {
    return serial(todo.path, () => rewriteNow(todo, (content) => updateTodoContent(content, patch)))
  }

  async function rewriteNow(todo: Todo, transform: (content: string) => string): Promise<boolean> {
    // Build the new content from the note as it is now (it may hold keys and a body we don't show).
    let content: string
    try {
      content = (await ctx.notes.read(todo.path)).content
    } catch (err) {
      fail(err)
      return false
    }
    let next: string
    try {
      next = transform(content)
    } catch (err) {
      fail(err instanceof TodoError ? err : new Error(message(err)))
      return false
    }
    if (next === content) return true
    const updated = parseTodo(todo.path, next, todo.mtime) ?? todo
    // Not in the list any more (removed meanwhile): nothing to show, and nothing to write.
    if (!get().todos.some((t) => t.path === todo.path)) return false
    return optimistic({ todos: replace(updated) }, () => ctx.notes.write(todo.path, next))
  }

  /** The patch that puts back the fields `patch` changes. */
  const inverse = (todo: Todo, patch: TodoPatch): TodoPatch => {
    const back: TodoPatch = {}
    for (const k of Object.keys(patch) as (keyof TodoPatch)[]) {
      const v = (todo as unknown as Record<string, unknown>)[k]
      ;(back as Record<string, unknown>)[k] = v === undefined ? null : v
    }
    return back
  }

  return {
    use: (selector) => store(selector),
    get,
    load,
    reloadSoon,

    async add(input) {
      let fields
      try {
        fields = addFields(input, new Date())
      } catch (err) {
        fail(err)
        return null
      }
      const content = serializeTodo(fields, input.note ?? '')
      const name = newTodoName(get().folderOrder)
      const path = `${TODO_FOLDER}/${name}`
      const todo = parseTodo(path, content)!
      const ok = await optimistic({ todos: [todo, ...get().todos], folderOrder: [name, ...get().folderOrder] }, () =>
        ctx.notes.create(path, content, { placeAtTop: true }),
      )
      return ok ? todo : null
    },

    async update(todo, patch) {
      await patchTodo(todo, patch)
    },

    async setBody(todo, body) {
      await serial(todo.path, () => rewriteNow(todo, (content) => setTodoBody(content, body)))
    },

    async complete(todo) {
      const { patch, nextDue } = completionPatch(todo, new Date())
      const back = inverse(todo, patch)
      if (await patchTodo(todo, patch)) {
        offerUndo({
          label: nextDue ? `"${todo.title}" moved to its next date` : `Done: ${todo.title}`,
          run: async () => {
            const current = get().todos.find((t) => t.path === todo.path)
            if (current) await patchTodo(current, back)
          },
        })
      }
    },

    async reopen(todo) {
      await patchTodo(todo, REOPEN_PATCH)
    },

    async remove(todo) {
      await optimistic(
        { todos: get().todos.filter((t) => t.path !== todo.path), folderOrder: get().folderOrder.filter((n) => n !== todo.name) },
        () => serial(todo.path, () => ctx.notes.remove(todo.path)),
      )
    },

    async reorder(dragged, target) {
      if (dragged.path === target.path) return
      const order = get().folderOrder.filter((n) => n !== dragged.name)
      const todos = get().todos
      const movingDown = todos.indexOf(dragged) < todos.indexOf(target)
      const at = order.indexOf(target.name)
      if (at === -1) return
      order.splice(movingDown ? at + 1 : at, 0, dragged.name)
      const rank = new Map(order.map((n, i) => [n, i]))
      const sorted = [...todos].sort((a, b) => (rank.get(a.name) ?? 1e9) - (rank.get(b.name) ?? 1e9))
      await optimistic({ folderOrder: order, todos: sorted }, () => ctx.notes.setOrder(TODO_FOLDER, order))
    },

    async archiveDone() {
      const done = get().todos.filter((t) => t.status === 'done')
      if (done.length === 0) return 0
      const archived = new Set((await ctx.notes.list(TODO_ARCHIVE_FOLDER).catch(() => [])).map((e) => e.name.toLowerCase()))
      let moved = 0
      for (const t of done) {
        let name = t.name
        if (archived.has(name.toLowerCase())) name = newTodoName(archived)
        archived.add(name.toLowerCase())
        const ok = await optimistic(
          { todos: get().todos.filter((x) => x.path !== t.path), folderOrder: get().folderOrder.filter((n) => n !== t.name) },
          () => serial(t.path, () => ctx.notes.move(t.path, `${TODO_ARCHIVE_FOLDER}/${name}`)),
        )
        if (!ok) break
        moved++
      }
      return moved
    },

    open(todo) {
      ctx.notes.open(todo.path)
    },

    clearError: () => set({ error: null }),
    clearUndo: () => {
      if (undoTimer) clearTimeout(undoTimer)
      set({ undo: null })
    },
    tick: () => set({ now: Date.now() }),
  }
}
