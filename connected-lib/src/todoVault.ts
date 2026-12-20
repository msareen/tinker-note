/**
 * Todo operations against a vault, shared by the CLI's `tinkernote todo` and
 * the MCP todo tools (one implementation, two thin front ends). Everything goes
 * through a {@link VaultSession}, so an encrypted vault is decrypted and
 * encrypted on this machine exactly as for `read_note`/`write_note`, and remote
 * MCP keeps its route allowlist (files, folders, order).
 *
 * The board's manual order is the `Todos` folder's sidebar order
 * (`PUT /api/order`), so the app, the CLI and MCP agree on it.
 */
import { TinkerApiError, type TreeNode } from './api.js'
import { reorderInFolder, ReorderError, type ReorderTarget } from './order.js'
import { reshareIfShared } from './share.js'
import {
  TODO_ARCHIVE_FOLDER,
  TODO_FOLDER,
  TodoError,
  applyStepChange,
  applyTodoPatch,
  completionPatch,
  formatDue,
  editPatch,
  formatTodoLine,
  newTodoName,
  parseTodo,
  REOPEN_PATCH,
  serializeTodo,
  validatePatch,
  allTags,
  type Todo,
  addFields,
  type AddTodoInput,
  type TodoEditInput,
  type StepChange,
  type TodoPatch,
} from './todo.js'

export type { AddTodoInput } from './todo.js'
import type { VaultSession } from './vault.js'

/** The `Todos` folder's direct children (in saved order), or `[]` when it doesn't exist yet. */
export function todoFolderChildren(tree: TreeNode[]): TreeNode[] {
  return tree.find((n) => n.type === 'folder' && n.path === TODO_FOLDER)?.children ?? []
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await fn(items[i])
      }
    })
  )
  return out
}

export interface TodoListing {
  /** Every todo (open and done) in the folder's saved order. */
  todos: Todo[]
  /** The folder's full listing (names, incl. `Archive` and non-todo notes), in saved order. */
  folderOrder: string[]
}

/** Reads every todo in `Todos/` (not `Todos/Archive/`). Notes there without `type: todo` are skipped. */
export async function listTodos(session: VaultSession): Promise<TodoListing> {
  const children = todoFolderChildren((await session.client.listTree()).tree ?? [])
  const files = children.filter((n) => n.type === 'file' && /\.md$/i.test(n.name))
  const read = await mapLimit(files, 6, async (n) => {
    try {
      return parseTodo(n.path, (await session.readNote(n.path)).content, n.mtime)
    } catch (err) {
      // A note that vanished in between is skipped; anything else (a key that can't decrypt) is real.
      if (err instanceof TinkerApiError && err.status === 404) return null
      throw err
    }
  })
  return { todos: read.filter((t): t is Todo => t !== null), folderOrder: children.map((n) => n.name) }
}

/**
 * Finds the todo `ref` names: an id (`7f3k9q`, `t-7f3k9q`), a path
 * (`Todos/t-7f3k9q.md`), a file name, or an unambiguous title prefix
 * (case-insensitive; an exact title wins over a prefix).
 */
export function findTodo(todos: Todo[], ref: string): Todo {
  const r = ref.trim()
  if (!r) throw new TodoError('Name a todo: its id, path or the start of its title')
  const low = r.toLowerCase()
  const byKey = todos.find(
    (t) => t.id.toLowerCase() === low || `t-${t.id}`.toLowerCase() === low || t.name.toLowerCase() === low || t.path.toLowerCase() === low.replace(/^\/+/, '')
  )
  if (byKey) return byKey
  const exact = todos.filter((t) => t.title.toLowerCase() === low)
  if (exact.length === 1) return exact[0]
  const prefix = exact.length ? exact : todos.filter((t) => t.title.toLowerCase().startsWith(low))
  if (prefix.length === 1) return prefix[0]
  if (prefix.length === 0) throw new TodoError(`No todo matches "${r}"`)
  throw new TodoError(`"${r}" matches ${prefix.length} todos; use the id:\n${prefix.map((t) => `  ${t.id}  ${t.title}${t.status === 'done' ? ' (done)' : ''}`).join('\n')}`)
}

/**
 * A todo just saved. `shareWarning` is set when it has a share link that could not be refreshed
 * (remote MCP may not touch share links): the edit stands, but the public page is out of date,
 * which the CLI and MCP say, as `write` / `write_note` do.
 */
export type SavedTodo = Todo & { shareWarning?: string }

/**
 * Saves an edited todo and, when it has a share link, refreshes the shared page,
 * as the board does (`components/plugins/notesHost.ts`). The refresh never fails
 * the edit (`reshareIfShared` doesn't throw); its failure comes back as the warning.
 */
async function saveTodo(session: VaultSession, path: string, content: string): Promise<string | undefined> {
  await session.writeNote(path, content, { forceUpdate: true })
  const r = await reshareIfShared(session, path, content)
  return r && 'error' in r ? r.error : undefined
}

async function rewrite(session: VaultSession, todo: Todo, patch: TodoPatch): Promise<SavedTodo> {
  const raw = (await session.readNote(todo.path)).content
  const next = applyTodoPatch(raw, patch) // a repeating todo's next round also unticks its steps
  const shareWarning = await saveTodo(session, todo.path, next)
  const saved = parseTodo(todo.path, next) ?? todo
  return shareWarning ? { ...saved, shareWarning } : saved
}

/** `line`, then the share warning on its own line, if there is one (MCP tool text; the CLI prints it on stderr). */
export function withShareWarning(line: string, warning: string | undefined): string {
  return warning ? `${line}\nwarning: ${warning}` : line
}

/** The JSON field for the share warning, to spread into a result. */
export function shareWarningJson(warning: string | undefined): { shareWarning?: string } {
  return warning ? { shareWarning: warning } : {}
}

/** Creates a todo at the top of the board. */
export async function addTodo(session: VaultSession, input: AddTodoInput, now: Date = new Date()): Promise<Todo> {
  const content = serializeTodo(addFields(input, now), input.note ?? '')
  const children = todoFolderChildren((await session.client.listTree()).tree ?? [])
  const name = newTodoName(children.map((n) => n.name))
  const path = `${TODO_FOLDER}/${name}`
  await session.writeNote(path, content)
  // New todos go to the top, as the app's quick add does. The order is a nicety: never fail the add over it.
  try {
    await session.client.setFolderOrder(TODO_FOLDER, [name, ...children.map((n) => n.name).filter((n) => n !== name)])
  } catch {
    /* left where the server put it */
  }
  return parseTodo(path, content)!
}

/** Changes fields of a todo (`status: 'done'` completes it, so a repeating one moves on). */
export async function updateTodo(session: VaultSession, ref: string, input: TodoEditInput, now: Date = new Date()): Promise<SavedTodo> {
  const todo = findTodo((await listTodos(session)).todos, ref)
  const patch = editPatch(input, todo, now)
  if (Object.keys(patch).length === 0) throw new TodoError('Nothing to change')
  return rewrite(session, todo, patch)
}

export interface CompleteResult {
  todo: SavedTodo
  /** Set when the todo repeats: it stays open with this new due date. */
  nextDue?: string
}

/** Completes a todo; a repeating one moves to its next date and stays open. */
export async function completeTodo(session: VaultSession, ref: string, now: Date = new Date()): Promise<CompleteResult> {
  const todo = findTodo((await listTodos(session)).todos, ref)
  if (todo.status === 'done') throw new TodoError(`"${todo.title}" is already done`)
  const { patch, nextDue } = completionPatch(todo, now)
  return { todo: await rewrite(session, todo, patch), ...(nextDue ? { nextDue } : {}) }
}

export async function reopenTodo(session: VaultSession, ref: string): Promise<SavedTodo> {
  const todo = findTodo((await listTodos(session)).todos, ref)
  if (todo.status === 'open') throw new TodoError(`"${todo.title}" is not done`)
  return rewrite(session, todo, REOPEN_PATCH)
}

/** One todo, with its details and steps (`todoDetailJson` / `formatTodoDetail` show them). */
export async function getTodo(session: VaultSession, ref: string): Promise<Todo> {
  return findTodo((await listTodos(session)).todos, ref)
}

export interface StepResult {
  todo: Todo
  /** The todo has a share link that could not be refreshed (see {@link SavedTodo}). */
  shareWarning?: string
  /** Ticking the last open step completed the todo (a repeating one moved to `nextDue`). */
  completed: boolean
  nextDue?: string
  /** Unticking a step of a done todo (or adding one) reopened it. */
  reopened: boolean
}

/**
 * Adds, ticks, unticks or removes one step of a todo, with the board's rules: ticking the last open
 * step completes the todo, and a done todo left with an open step is open again. Step numbers in
 * `change` count from 0 here; the CLI and MCP take them from 1, as `todo show` / `get_todo` number them.
 */
export async function changeTodoStep(session: VaultSession, ref: string, change: StepChange, now: Date = new Date()): Promise<StepResult> {
  const todo = findTodo((await listTodos(session)).todos, ref)
  const raw = (await session.readNote(todo.path)).content
  const r = applyStepChange(todo.path, raw, change, now)
  const shareWarning = r.content !== raw ? await saveTodo(session, todo.path, r.content) : undefined
  return { todo: parseTodo(todo.path, r.content) ?? todo, completed: r.completed, ...(r.nextDue ? { nextDue: r.nextDue } : {}), reopened: r.reopened, ...shareWarningJson(shareWarning) }
}

/** What a step change did, in a line. */
export function formatStepResult(r: StepResult, now: Date): string {
  const { done, total } = r.todo.subtasks
  const head = `"${r.todo.title}": ${done}/${total} steps done`
  if (r.completed) return r.nextDue ? `${head}; all done, so it moved to its next date (${formatDue(r.nextDue, now)}), steps unticked` : `${head}; all done, so the todo is done`
  if (r.reopened) return `${head}; the todo is open again`
  return head
}

/** Moves a todo to the recycle bin. */
export async function deleteTodo(session: VaultSession, ref: string): Promise<Todo> {
  const todo = findTodo((await listTodos(session)).todos, ref)
  await session.client.remove(todo.path)
  return todo
}

/** Where a todo goes in the manual order: an end, a 1-based position, or next to another todo (any todo reference). */
export type TodoReorderTarget = { position: 'top' | 'bottom' | number } | { before: string } | { after: string }

export interface TodoReorderResult {
  todo: Todo
  position: number
  /** The open todos' titles in the new manual order. */
  order: Todo[]
}

/**
 * Changes a todo's place in the manual order. Positions count open todos only
 * (what the board shows), and are mapped onto the folder's full order.
 */
export async function reorderTodo(session: VaultSession, ref: string, target: TodoReorderTarget): Promise<TodoReorderResult> {
  const { todos } = await listTodos(session)
  const todo = findTodo(todos, ref)
  const open = todos.filter((t) => t.status === 'open' && t.path !== todo.path)
  let folderTarget: ReorderTarget
  if ('position' in target) {
    const p = target.position
    if (p === 'top') folderTarget = open.length ? { before: open[0].path } : { position: 'top' }
    else if (p === 'bottom') folderTarget = open.length ? { after: open[open.length - 1].path } : { position: 'bottom' }
    else {
      const n = Math.floor(p)
      if (!(n >= 1)) throw new TodoError('position must be "top", "bottom" or a number from 1')
      folderTarget = n > open.length ? (open.length ? { after: open[open.length - 1].path } : { position: 'bottom' }) : { before: open[n - 1].path }
    }
  } else {
    const other = findTodo(todos, 'before' in target ? target.before : target.after)
    if (other.path === todo.path) throw new TodoError('A todo cannot be placed before or after itself')
    folderTarget = 'before' in target ? { before: other.path } : { after: other.path }
  }
  try {
    const r = await reorderInFolder(session.client, todo.path, folderTarget)
    const byName = new Map(todos.map((t) => [t.name, t]))
    const order = r.order.map((n) => byName.get(n)).filter((t): t is Todo => !!t && t.status === 'open')
    return { todo, position: order.findIndex((t) => t.path === todo.path) + 1, order }
  } catch (err) {
    if (err instanceof ReorderError) throw new TodoError(err.message)
    throw err
  }
}

/** Moves every done todo into `Todos/Archive/`. Returns the ones moved. */
export async function archiveDone(session: VaultSession): Promise<Todo[]> {
  const { todos } = await listTodos(session)
  const done = todos.filter((t) => t.status === 'done')
  if (done.length === 0) return []
  const tree = (await session.client.listTree()).tree ?? []
  const archive = todoFolderChildren(tree).find((n) => n.type === 'folder' && n.path === TODO_ARCHIVE_FOLDER)
  const taken = new Set((archive?.children ?? []).map((n) => n.name.toLowerCase()))
  const moved: Todo[] = []
  for (const t of done) {
    let name = t.name
    if (taken.has(name.toLowerCase())) name = newTodoName(taken)
    taken.add(name.toLowerCase())
    await session.client.move(t.path, `${TODO_ARCHIVE_FOLDER}/${name}`)
    moved.push(t)
  }
  return moved
}

/** Tags on open todos, with counts. */
export async function todoTags(session: VaultSession): Promise<{ tag: string; count: number }[]> {
  return allTags((await listTodos(session)).todos.filter((t) => t.status === 'open'))
}

// ── Text output shared by the CLI and MCP ──────────────────────────────────

export function formatTodoList(todos: Todo[], now: Date, empty = 'No todos'): string {
  return todos.length ? todos.map((t, i) => formatTodoLine(t, now, i + 1)).join('\n') : empty
}

export function formatComplete(r: CompleteResult, now: Date): string {
  return r.nextDue ? `done "${r.todo.title}"; it repeats, next due ${formatTodoLine(r.todo, now)}` : `done ${formatTodoLine(r.todo, now)}`
}

export function formatTodoReorder(r: TodoReorderResult, now: Date): string {
  return `moved "${r.todo.title}" to position ${r.position}\n${formatTodoList(r.order, now)}`
}

export function formatArchive(moved: Todo[]): string {
  return moved.length ? `archived ${moved.length} done todo${moved.length === 1 ? '' : 's'} to ${TODO_ARCHIVE_FOLDER}/\n${moved.map((t) => `  ${t.title}`).join('\n')}` : 'No done todos to archive'
}

export function formatTags(tags: { tag: string; count: number }[]): string {
  return tags.length ? tags.map((t) => `#${t.tag}  ${t.count}`).join('\n') : 'No tags on open todos'
}
