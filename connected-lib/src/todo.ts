/**
 * Todos: notes of a special kind, kept in the vault's `Todos/` folder.
 *
 * This module is the pure half, shared by the app's Todo plugin, the CLI's
 * `tinkernote todo` and the MCP todo tools: the note format, due dates and
 * urgency, sorting and filtering, quick-add parsing and recurrence. It does no
 * I/O and imports nothing, so it runs in the browser and under Node alike. The
 * vault operations for the CLI and MCP are in `todoVault.ts`; the app plugin
 * does its own I/O through `ctx.notes`.
 *
 * A todo is a markdown note whose frontmatter has `type: todo`:
 *
 * ```markdown
 * ---
 * type: todo
 * title: Pay rent
 * status: open            # open | done
 * due: 2026-12-20T17:00   # local wall-clock time, or a date only
 * priority: 1             # 1 high … 3 low
 * tags: [home, finance]
 * repeat: monthly
 * estimate: 30m
 * created: 2026-12-16T10:04:00.000Z
 * ---
 * Details. `- [ ]` lines are subtasks.
 * ```
 *
 * File names are random (`t-7f3k9q.md`), never derived from the title: names
 * and the folder order are plaintext on the server even in an encrypted vault.
 */

export const TODO_FOLDER = 'Todos'
export const TODO_ARCHIVE_FOLDER = 'Todos/Archive'

export type TodoStatus = 'open' | 'done'
export type TodoPriority = 1 | 2 | 3
export type UrgencyBucket = 'overdue' | 'today' | 'tomorrow' | 'week' | 'later' | 'none'
export type TodoSort = 'manual' | 'urgency' | 'due' | 'created' | 'priority'

export const TODO_SORTS: TodoSort[] = ['manual', 'urgency', 'due', 'created', 'priority']
export const URGENCY_BUCKETS: UrgencyBucket[] = ['overdue', 'today', 'tomorrow', 'week', 'later', 'none']
export const BUCKET_LABELS: Record<UrgencyBucket, string> = {
  overdue: 'Overdue',
  today: 'Today',
  tomorrow: 'Tomorrow',
  week: 'This week',
  later: 'Later',
  none: 'No date',
}
export const TODO_COLORS = ['yellow', 'green', 'blue', 'pink', 'purple', 'orange', 'gray'] as const
export type TodoColor = (typeof TODO_COLORS)[number]

export interface Todo {
  /** Vault path, e.g. `Todos/t-7f3k9q.md`. */
  path: string
  /** File name, e.g. `t-7f3k9q.md`. */
  name: string
  /** The random part of the name, e.g. `7f3k9q`. */
  id: string
  title: string
  status: TodoStatus
  /** `YYYY-MM-DD` or `YYYY-MM-DDTHH:mm`, local time. */
  due?: string
  priority?: TodoPriority
  tags: string[]
  /** Canonical form, see {@link normalizeRepeat}. */
  repeat?: string
  /** Canonical form, see {@link normalizeEstimate}. */
  estimate?: string
  color?: TodoColor
  /** ISO timestamp. */
  created?: string
  /** ISO timestamp: when it was done (for a repeating todo, when it was last done). */
  completed?: string
  /** `YYYY-MM-DD`: hidden until this day. */
  snoozed?: string
  /** The markdown after the frontmatter. */
  body: string
  subtasks: { done: number; total: number }
  /** Seconds, from the file tree, when known. */
  mtime?: number
}

/** The fields a todo's frontmatter holds, as values to write. */
export interface TodoFields {
  title: string
  status?: TodoStatus
  due?: string
  priority?: TodoPriority
  tags?: string[]
  repeat?: string
  estimate?: string
  color?: TodoColor
  created?: string
  completed?: string
  snoozed?: string
}

/** A change to a todo. `null` removes the key; a key left out is untouched. */
export type TodoPatch = {
  [K in keyof TodoFields]?: TodoFields[K] | null
}

/** A request that can't be carried out. The message is meant for the user. */
export class TodoError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TodoError'
  }
}

// ── Frontmatter (a small YAML subset) ──────────────────────────────────────

interface FrontmatterEntry {
  key: string | null
  lines: string[]
}

interface SplitNote {
  eol: string
  /** Top-level entries in order; a `null` key holds comments and blank lines. */
  entries: FrontmatterEntry[]
  body: string
  hadFrontmatter: boolean
}

function splitNote(content: string): SplitNote {
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const text = content.replace(/^﻿/, '')
  const lines = text.split(/\r?\n/)
  if (lines[0] !== '---') return { eol, entries: [], body: content, hadFrontmatter: false }
  const end = lines.findIndex((l, i) => i > 0 && (l === '---' || l === '...'))
  if (end === -1) return { eol, entries: [], body: content, hadFrontmatter: false }
  const entries: FrontmatterEntry[] = []
  for (const line of lines.slice(1, end)) {
    const key = /^([A-Za-z_][\w-]*)\s*:/.exec(line)?.[1]
    if (key) entries.push({ key, lines: [line] })
    else if (/^\s/.test(line) && entries.length && entries[entries.length - 1].key) entries[entries.length - 1].lines.push(line)
    else entries.push({ key: null, lines: [line] })
  }
  // Byte-exact body: everything after the closing line's end of line.
  let offset = 0
  for (let i = 0; i <= end; i++) {
    offset = text.indexOf('\n', offset)
    if (offset === -1) return { eol, entries, body: '', hadFrontmatter: true }
    offset += 1
  }
  return { eol, entries, body: text.slice(offset), hadFrontmatter: true }
}

function unquote(raw: string): string {
  const v = raw.trim()
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'")
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    try {
      return JSON.parse(v) as string
    } catch {
      return v.slice(1, -1)
    }
  }
  // An unquoted value ends at ` #` (a YAML comment).
  const hash = v.search(/\s#/)
  return (hash === -1 ? v : v.slice(0, hash)).trim()
}

function splitInlineList(inner: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote: string | null = null
  for (const ch of inner) {
    if (quote) {
      cur += ch
      if (ch === quote) quote = null
    } else if (ch === "'" || ch === '"') {
      quote = ch
      cur += ch
    } else if (ch === ',') {
      out.push(cur)
      cur = ''
    } else cur += ch
  }
  if (cur.trim()) out.push(cur)
  return out.map(unquote).filter(Boolean)
}

/** Reads an entry as a string or a list of strings. */
function entryValue(entry: FrontmatterEntry): string | string[] {
  const first = entry.lines[0]
  const raw = first.slice(first.indexOf(':') + 1).trim()
  if (raw.startsWith('[')) {
    const close = raw.lastIndexOf(']')
    return splitInlineList(raw.slice(1, close === -1 ? undefined : close))
  }
  if (raw === '' || raw.startsWith('#')) {
    const items = entry.lines
      .slice(1)
      .map((l) => /^\s*-\s+(.*)$/.exec(l)?.[1])
      .filter((x): x is string => x !== undefined)
      .map(unquote)
      .filter(Boolean)
    return items.length || entry.lines.length > 1 ? items : ''
  }
  return unquote(raw)
}

/** Reads a leading `---` frontmatter block as flat key → string | string[]. */
export function readFrontmatter(content: string): { data: Record<string, string | string[]>; body: string; hasFrontmatter: boolean } {
  const split = splitNote(content)
  const data: Record<string, string | string[]> = {}
  for (const e of split.entries) if (e.key) data[e.key] = entryValue(e)
  return { data, body: split.body, hasFrontmatter: split.hadFrontmatter }
}

const PLAIN_SCALAR = /^[A-Za-z0-9][\w .,/()+-]*$/
const LOOKS_TYPED = /^(true|false|yes|no|on|off|null|~)$/i

function quoteScalar(v: string): string {
  const looksNumeric = /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(v) || /^0[xo]/i.test(v)
  if (PLAIN_SCALAR.test(v) && !v.endsWith(' ') && !LOOKS_TYPED.test(v) && !looksNumeric) return v
  return `'${v.replace(/'/g, "''")}'`
}

function formatValue(key: string, value: string | number | string[]): string {
  if (Array.isArray(value)) return `${key}: [${value.map(quoteScalar).join(', ')}]`
  if (typeof value === 'number') return `${key}: ${value}`
  // Dates, timestamps and enum-like values stay unquoted so the file reads naturally.
  if (/^\d{4}-\d{2}-\d{2}([T ][\d:.]+Z?)?$/.test(value)) return `${key}: ${value}`
  return `${key}: ${quoteScalar(value)}`
}

/** Frontmatter keys in the order a new todo is written. */
const KEY_ORDER: (keyof TodoFields | 'type')[] = ['type', 'title', 'status', 'due', 'priority', 'tags', 'repeat', 'estimate', 'color', 'snoozed', 'created', 'completed']

/**
 * Applies `patch` to a note's frontmatter, changing only the keys it names:
 * every other line of the frontmatter, and the body, are kept byte for byte.
 * A note with no frontmatter gets one.
 */
export function updateFrontmatter(content: string, patch: Record<string, string | number | string[] | null | undefined>): string {
  const split = splitNote(content)
  const entries = split.entries.slice()
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    const at = entries.findIndex((e) => e.key === key)
    if (value === null) {
      if (at !== -1) entries.splice(at, 1)
      continue
    }
    const entry: FrontmatterEntry = { key, lines: [formatValue(key, value)] }
    if (at !== -1) entries[at] = entry
    else {
      // Put a new key right after the last known key that precedes it in KEY_ORDER, else before the
      // first known key that follows it, else at the end (before trailing comments/blank lines).
      const rank = KEY_ORDER.indexOf(key as keyof TodoFields)
      const rankOf = (e: FrontmatterEntry) => (e.key ? KEY_ORDER.indexOf(e.key as keyof TodoFields) : -1)
      let insertAt = -1
      if (rank !== -1) {
        for (let i = entries.length - 1; i >= 0; i--) {
          const r = rankOf(entries[i])
          if (r !== -1 && r < rank) {
            insertAt = i + 1
            break
          }
        }
        if (insertAt === -1) {
          const after = entries.findIndex((e) => rankOf(e) > rank)
          if (after !== -1) insertAt = after
        }
      }
      if (insertAt === -1) {
        insertAt = entries.length
        while (insertAt > 0 && !entries[insertAt - 1].key) insertAt--
      }
      entries.splice(insertAt, 0, entry)
    }
  }
  const eol = split.eol
  const fm = ['---', ...entries.flatMap((e) => e.lines), '---'].join(eol) + eol
  if (!split.hadFrontmatter) return fm + (content ? eol + content : '')
  return fm + split.body
}

// ── Values ─────────────────────────────────────────────────────────────────

const DUE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?$/

/** A valid due value (`YYYY-MM-DD` or `YYYY-MM-DDTHH:mm`), or undefined. */
export function normalizeDue(v: string | undefined): string | undefined {
  const m = v ? DUE_RE.exec(v.trim()) : null
  if (!m) return undefined
  const [, y, mo, d, h, mi] = m
  const date = new Date(+y, +mo - 1, +d)
  if (date.getFullYear() !== +y || date.getMonth() !== +mo - 1 || date.getDate() !== +d) return undefined
  if (h !== undefined && (+h > 23 || +mi > 59)) return undefined
  return h !== undefined ? `${y}-${mo}-${d}T${h}:${mi}` : `${y}-${mo}-${d}`
}

export function normalizePriority(v: unknown): TodoPriority | undefined {
  if (v === 1 || v === 2 || v === 3) return v
  if (typeof v !== 'string') return undefined
  const s = v.trim().toLowerCase().replace(/^[!p]/, '')
  if (s === '1' || s === 'high') return 1
  if (s === '2' || s === 'medium' || s === 'med') return 2
  if (s === '3' || s === 'low') return 3
  return undefined
}

const TAG_RE = /^[\p{L}\p{N}_/-]{1,40}$/u

/** Lower-cased, `#`-less tag, or undefined when it isn't a valid tag. */
export function normalizeTag(v: string): string | undefined {
  const t = v.trim().replace(/^#/, '').toLowerCase()
  return TAG_RE.test(t) ? t : undefined
}

/** Canonical estimate (`30m`, `1h`, `1h30m`), or undefined. */
export function normalizeEstimate(v: string | undefined): string | undefined {
  const minutes = estimateMinutes(v)
  if (minutes === undefined) return undefined
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return h && m ? `${h}h${m}m` : h ? `${h}h` : `${m}m`
}

export function estimateMinutes(v: string | undefined): number | undefined {
  if (!v) return undefined
  const s = v.trim().toLowerCase().replace(/^~/, '').replace(/\s+/g, '')
  const m = /^(?:(\d+(?:\.\d+)?)h)?(?:(\d+)m(?:in)?)?$/.exec(s)
  if (!m || (!m[1] && !m[2])) return undefined
  const total = Math.round((m[1] ? parseFloat(m[1]) * 60 : 0) + (m[2] ? parseInt(m[2], 10) : 0))
  return total > 0 && total <= 100 * 60 ? total : undefined
}

const UNIT_ALIASES: Record<string, 'days' | 'weeks' | 'months' | 'years'> = {
  d: 'days', day: 'days', days: 'days',
  w: 'weeks', wk: 'weeks', week: 'weeks', weeks: 'weeks',
  m: 'months', mo: 'months', month: 'months', months: 'months',
  y: 'years', yr: 'years', year: 'years', years: 'years',
}

/**
 * Canonical repeat rule, or undefined. Accepts `daily`, `weekdays`, `weekly`,
 * `monthly`, `yearly`, `every day|week|month|year`, `every N days|weeks|months`.
 */
export function normalizeRepeat(v: string | undefined): string | undefined {
  if (!v) return undefined
  const s = v.trim().toLowerCase().replace(/\s+/g, ' ').replace(/^every /, '')
  const simple: Record<string, string> = {
    daily: 'daily', day: 'daily', weekdays: 'weekdays', weekday: 'weekdays', workday: 'weekdays', workdays: 'weekdays',
    weekly: 'weekly', week: 'weekly', monthly: 'monthly', month: 'monthly', yearly: 'yearly', year: 'yearly', annually: 'yearly',
  }
  if (simple[s]) return simple[s]
  const m = /^(\d{1,3}) ?([a-z]+)$/.exec(s)
  if (!m) return undefined
  const n = parseInt(m[1], 10)
  const unit = UNIT_ALIASES[m[2]]
  if (!unit || n < 1) return undefined
  if (n === 1) return { days: 'daily', weeks: 'weekly', months: 'monthly', years: 'yearly' }[unit]
  return `every ${n} ${unit}`
}

/** Human text for a repeat rule. */
export function repeatLabel(repeat: string): string {
  return { daily: 'Every day', weekdays: 'Every weekday', weekly: 'Every week', monthly: 'Every month', yearly: 'Every year' }[repeat] ?? repeat.replace(/^every/, 'Every')
}

// ── Parsing and writing a todo ─────────────────────────────────────────────

const NAME_RE = /^t-([a-z0-9]{4,16})\.md$/
const ID_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'

export function baseNameOf(p: string): string {
  return p.split('/').pop() ?? p
}

/** The id inside a todo file name (`t-7f3k9q.md` → `7f3k9q`); for another name, the name without `.md`. */
export function todoIdFromName(name: string): string {
  return NAME_RE.exec(name)?.[1] ?? name.replace(/\.md$/i, '')
}

/** A fresh `t-xxxxxx.md` name not in `existing`. */
export function newTodoName(existing: Iterable<string> = [], random: () => number = Math.random): string {
  const taken = new Set(Array.from(existing, (n) => n.toLowerCase()))
  const rand = (): number => {
    const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto
    if (random === Math.random && c?.getRandomValues) return c.getRandomValues(new Uint8Array(1))[0] / 256
    return random()
  }
  for (let attempt = 0; attempt < 100; attempt++) {
    let id = ''
    for (let i = 0; i < 6; i++) id += ID_ALPHABET[Math.floor(rand() * ID_ALPHABET.length) % ID_ALPHABET.length]
    const name = `t-${id}.md`
    if (!taken.has(name)) return name
  }
  throw new TodoError('Could not pick a free todo file name')
}

/** Counts `- [ ]` / `- [x]` lines (outside code fences). */
export function subtaskProgress(body: string): { done: number; total: number } {
  let done = 0
  let total = 0
  let fence = false
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence
    if (fence) continue
    const m = /^\s*[-*+]\s+\[([ xX])\]\s/.exec(line + ' ')
    if (m) {
      total++
      if (m[1] !== ' ') done++
    }
  }
  return { done, total }
}

/** One checklist line of a todo's body. */
export interface Subtask {
  done: boolean
  text: string
  /**
   * What comes before the tick box in the note, e.g. `"- "` or `"  * "` for a sub-step: written
   * back as it was, so editing on the board never flattens sub-steps or changes bullets.
   * Absent = `"- "`.
   */
  marker?: string
}

/** How deep a step is nested, from its marker's indent (two spaces or a tab a level; at most 3). */
export function stepDepth(s: Pick<Subtask, 'marker'>): number {
  const indent = /^[ \t]*/.exec(s.marker ?? '')![0].replace(/\t/g, '  ').length
  return Math.min(3, Math.floor(indent / 2))
}

const TASK_LINE = /^\s*[-*+]\s+\[([ xX])\](?:\s+(.*))?$/
/** A step line in parts: marker (indent, bullet, space), tick, text. */
const STEP_PARTS = /^(\s*[-*+]\s+)\[([ xX])\](?:\s+(.*))?$/

function stepOf(line: string): Subtask | null {
  const m = STEP_PARTS.exec(line)
  if (!m) return null
  const step: Subtask = { done: m[2] !== ' ', text: (m[3] ?? '').trim() }
  if (m[1] !== '- ') step.marker = m[1]
  return step
}
const FENCE_LINE = /^\s*(```|~~~)/

/**
 * A todo's body as free text followed by a checklist, the shape the board edits in place. Null
 * when it isn't that shape (steps between paragraphs, or inside a code fence): the board then
 * edits the body as plain markdown rather than reorder someone's note.
 */
export function splitChecklist(body: string): { details: string; steps: Subtask[] } | null {
  const lines = body.replace(/\s+$/, '').split(/\r?\n/)
  let start = lines.length
  while (start > 0 && TASK_LINE.test(lines[start - 1])) start--
  const prose = lines.slice(0, start)
  if (prose.some((l) => TASK_LINE.test(l))) return null
  if (prose.filter((l) => FENCE_LINE.test(l)).length % 2 === 1) return null
  const steps = lines.slice(start).map((l) => stepOf(l)!)
  return { details: prose.join('\n').trim(), steps }
}

/**
 * What a card shows at rest: the body's text (every line that isn't a step, outside code fences
 * too, trimmed) and every step in order, wherever it sits in the note.
 */
export function bodyOverview(body: string): { text: string; steps: Subtask[] } {
  const text: string[] = []
  const steps: Subtask[] = []
  let fence = false
  for (const line of body.split(/\r?\n/)) {
    if (FENCE_LINE.test(line)) fence = !fence
    const step = fence ? null : stepOf(line.replace(/\r$/, ''))
    if (step) steps.push(step)
    else text.push(line)
  }
  return { text: text.join('\n').replace(/\n{3,}/g, '\n\n').trim(), steps }
}

/**
 * Ticks or unticks the `index`-th step (as {@link bodyOverview} counts them) in a todo note's
 * content, changing only that one character. Unchanged content when there is no such step.
 */
export function toggleTodoSubtask(content: string, index: number): string {
  const { body } = readFrontmatter(content)
  const head = content.slice(0, content.length - body.length)
  let seen = -1
  let fence = false
  let offset = 0
  for (const line of body.split('\n')) {
    if (FENCE_LINE.test(line)) fence = !fence
    const m = fence ? null : /^(\s*[-*+]\s+\[)([ xX])\](?:\s|$)/.exec(line.replace(/\r$/, ''))
    if (m && ++seen === index) {
      const at = head.length + offset + m[1].length
      return content.slice(0, at) + (m[2] === ' ' ? 'x' : ' ') + content.slice(at + 1)
    }
    offset += line.length + 1
  }
  return content
}

/** Where each step's line is in a note: offsets into `content`, in `bodyOverview` order. */
function stepLines(content: string): { start: number; end: number; box: number; done: boolean }[] {
  const { body } = readFrontmatter(content)
  const head = content.length - body.length
  const out: { start: number; end: number; box: number; done: boolean }[] = []
  let fence = false
  let offset = head
  for (const line of body.split('\n')) {
    if (FENCE_LINE.test(line)) fence = !fence
    const m = fence ? null : /^(\s*[-*+]\s+\[)([ xX])\](?:\s|$)/.exec(line.replace(/\r$/, ''))
    if (m) out.push({ start: offset, end: offset + line.length, box: offset + m[1].length, done: m[2] !== ' ' })
    offset += line.length + 1
  }
  return out
}

/** Adds an open step after the note's last step (or at the end of its body), keeping everything else. */
export function addTodoSubtask(content: string, text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) throw new TodoError('A step needs some text')
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const steps = stepLines(content)
  const last = steps.at(-1)
  const lineEnd = last ? (content[last.end - 1] === '\r' ? last.end - 1 : last.end) : -1
  if (last) return content.slice(0, lineEnd) + `${eol}- [ ] ${clean}` + content.slice(lineEnd)
  const { body } = readFrontmatter(content)
  const trimmed = content.replace(/(?:\r?\n)+$/, '')
  const sep = body.trim() ? eol + eol : trimmed.endsWith('---') ? eol : ''
  return `${trimmed}${sep}- [ ] ${clean}${eol}`
}

/** Removes the `index`-th step's line. Unchanged content when there is no such step. */
export function removeTodoSubtask(content: string, index: number): string {
  const step = stepLines(content)[index]
  if (!step) return content
  const next = content.indexOf('\n', step.end)
  return content.slice(0, step.start) + (next === -1 ? '' : content.slice(next + 1))
}

/** A change to one step, as the CLI, MCP and the board name it (`index` counts from 0, as `bodyOverview` lists them). */
/**
 * A change to a todo's steps; indexes are 0-based. `text` on check/uncheck/toggle/remove is the
 * step's text as the caller saw it: if the note changed since (a step added above it elsewhere),
 * the change goes to the one step with that text, or is refused, never to whatever now sits there.
 */
export type StepChange =
  | { add: string }
  | { check: number; text?: string }
  | { uncheck: number; text?: string }
  | { toggle: number; text?: string }
  | { remove: number; text?: string }
  | { body: string }

export interface StepChangeResult {
  content: string
  /** The last open step was ticked, so the todo was completed (a repeating one moved to `nextDue`, its steps unticked). */
  completed: boolean
  nextDue?: string
  /** A step of a done todo was unticked (or an open one added), so the todo is open again. */
  reopened: boolean
  /** The content with the step change only, before completing or reopening (what an undo goes back to). */
  changed: string
}

/**
 * Applies a step change with the board's rules: ticking the last open step of an open todo
 * completes it in the same write (a repeating one moves to its next date with its steps unticked,
 * for a fresh round), and a done todo left with an open step is reopened.
 */
export function applyStepChange(path: string, content: string, change: StepChange, now: Date): StepChangeResult {
  const before = parseTodo(path, content)
  if (!before) throw new TodoError(`${path} is not a todo`)
  const count = before.subtasks.total
  const at = (i: number) => {
    if (!Number.isInteger(i) || i < 0 || i >= count) {
      throw new TodoError(count ? `No step ${i + 1}: "${before.title}" has ${count} ${count === 1 ? 'step' : 'steps'}` : `"${before.title}" has no steps`)
    }
    return stepLines(content)[i]
  }
  /** The index to change: the given one, unless its text no longer matches what the caller saw. */
  const locate = (i: number, text: string | undefined): number => {
    if (text === undefined) return i
    const steps = bodyOverview(before.body).steps
    const norm = (t: string) => t.replace(/\s+/g, ' ').trim()
    if (steps[i] && norm(steps[i].text) === norm(text)) return i
    const hits = steps.flatMap((s, n) => (norm(s.text) === norm(text) ? [n] : []))
    if (hits.length === 1) return hits[0]
    throw new TodoError(`The steps of "${before.title}" changed since they were shown${hits.length ? '' : `: no step "${norm(text)}"`}; reload and try again`)
  }
  let changed: string
  if ('add' in change) changed = addTodoSubtask(content, change.add)
  else if ('body' in change) changed = setTodoBody(content, change.body)
  else if ('remove' in change) {
    const index = locate(change.remove, change.text)
    at(index)
    changed = removeTodoSubtask(content, index)
  } else {
    const index = locate('check' in change ? change.check : 'uncheck' in change ? change.uncheck : change.toggle, change.text)
    const step = at(index)
    const want = 'check' in change ? true : 'uncheck' in change ? false : !step.done
    changed = step.done === want ? content : toggleTodoSubtask(content, index)
  }
  const after = parseTodo(path, changed)!
  const allDone = (t: Todo) => t.subtasks.total > 0 && t.subtasks.done === t.subtasks.total
  const ticked = after.subtasks.done > before.subtasks.done
  if (after.status === 'open' && allDone(after) && !allDone(before) && ticked) {
    const { patch, nextDue } = completionPatch(after, now)
    return { content: applyTodoPatch(changed, patch), completed: true, ...(nextDue ? { nextDue } : {}), reopened: false, changed }
  }
  if (after.status === 'done' && after.subtasks.total > 0 && !allDone(after)) {
    return { content: updateTodoContent(changed, REOPEN_PATCH), completed: false, reopened: true, changed }
  }
  return { content: changed, completed: false, reopened: false, changed }
}

/** A todo with its details and numbered steps (`get_todo`, `todo show`). */
export function todoDetailJson(t: Todo, now: Date) {
  const { text, steps } = bodyOverview(t.body)
  return { ...todoJson(t, now), details: text, steps: steps.map((s, i) => ({ n: i + 1, done: s.done, text: s.text })) }
}

/** `todo show`: the todo's line, its details, then its steps numbered for `todo step`. */
export function formatTodoDetail(t: Todo, now: Date): string {
  const { text, steps } = bodyOverview(t.body)
  const lines = [formatTodoLine(t, now)]
  if (text) lines.push('', text)
  if (steps.length) lines.push('', 'Steps:', ...steps.map((s, i) => `  ${i + 1}. [${s.done ? 'x' : ' '}] ${s.text}`))
  return lines.join('\n')
}

/** Unticks every step of a todo note (a repeating todo's next round starts fresh), changing nothing else. */
export function untickSubtasks(content: string): string {
  const { body } = readFrontmatter(content)
  const head = content.slice(0, content.length - body.length)
  let fence = false
  const lines = body.split('\n').map((line) => {
    if (FENCE_LINE.test(line)) fence = !fence
    return fence ? line : line.replace(/^(\s*[-*+]\s+\[)[xX](\](?:\s|$))/, '$1 $2')
  })
  return head + lines.join('\n')
}

/** The body for free text plus a checklist (the inverse of {@link splitChecklist}). */
export function joinChecklist(details: string, steps: Subtask[]): string {
  const list = steps.map((s) => `${s.marker ?? '- '}[${s.done ? 'x' : ' '}] ${s.text.replace(/\s+/g, ' ').trim()}`.trimEnd()).join('\n')
  return [details.trim(), list].filter(Boolean).join('\n\n')
}

/**
 * Replaces a todo note's body, keeping its frontmatter byte for byte (and the note's line
 * endings). An empty body leaves just the frontmatter.
 */
export function setTodoBody(content: string, body: string): string {
  const split = splitNote(content)
  const head = content.slice(0, content.length - split.body.length)
  const text = body.replace(/^(?:[ \t]*\r?\n)+/, '').replace(/\s+$/, '')
  if (!text) return head
  const sep = head && !head.endsWith('\n') ? split.eol : ''
  return head + sep + split.eol + text.replace(/\r?\n/g, split.eol) + split.eol
}

/**
 * A todo as its public share page shows it: the title (frontmatter `title`, which the share page
 * uses as its heading), one line of what is set, then the details and steps. The note's own
 * frontmatter (colour, snooze, created…) stays private.
 */
export function todoShareMarkdown(todo: Todo, now: Date): string {
  const facts = [todo.status === 'done' ? '**Done**' : '**To do**']
  if (todo.due) facts.push(`**Due** ${formatDue(todo.due, now)}`)
  if (todo.priority) facts.push(`**Priority** ${({ 1: 'high', 2: 'medium', 3: 'low' } as const)[todo.priority]}`)
  if (todo.repeat) facts.push(`**Repeats** ${repeatLabel(todo.repeat).toLowerCase()}`)
  if (todo.estimate) facts.push(`**Takes** ${todo.estimate}`)
  if (todo.tags.length) facts.push(`**Tags** ${todo.tags.join(', ')}`)
  const body = todo.body.replace(/^(?:[ \t]*\r?\n)+/, '').replace(/\s+$/, '')
  // JSON's double-quoted string is valid YAML, so any title survives the share page's parser.
  return `---\ntitle: ${JSON.stringify(todo.title)}\n---\n\n${facts.join(' · ')}\n${body ? `\n${body}\n` : ''}`
}

function str(v: string | string[] | undefined): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined
}

/** True when the note's frontmatter says `type: todo`. */
export function isTodoContent(content: string): boolean {
  return readFrontmatter(content).data.type === 'todo'
}

/** Reads a todo note. `null` when it isn't one (no `type: todo`). Invalid values are dropped, never thrown. */
export function parseTodo(path: string, content: string, mtime?: number): Todo | null {
  const { data, body } = readFrontmatter(content)
  if (data.type !== 'todo') return null
  const name = baseNameOf(path)
  const tagsRaw = data.tags
  const tags = (Array.isArray(tagsRaw) ? tagsRaw : typeof tagsRaw === 'string' && tagsRaw ? tagsRaw.split(/[,\s]+/) : [])
    .map(normalizeTag)
    .filter((t): t is string => !!t)
  const color = str(data.color)?.toLowerCase()
  const snoozed = normalizeDue(str(data.snoozed))?.slice(0, 10)
  return {
    path,
    name,
    id: todoIdFromName(name),
    title: str(data.title) ?? (firstHeading(body) || name.replace(/\.md$/i, '')),
    status: data.status === 'done' ? 'done' : 'open',
    ...(normalizeDue(str(data.due)) ? { due: normalizeDue(str(data.due)) } : {}),
    ...(normalizePriority(str(data.priority)) ? { priority: normalizePriority(str(data.priority)) } : {}),
    tags: [...new Set(tags)],
    ...(normalizeRepeat(str(data.repeat)) ? { repeat: normalizeRepeat(str(data.repeat)) } : {}),
    ...(normalizeEstimate(str(data.estimate)) ? { estimate: normalizeEstimate(str(data.estimate)) } : {}),
    ...(color && (TODO_COLORS as readonly string[]).includes(color) ? { color: color as TodoColor } : {}),
    ...(str(data.created) ? { created: str(data.created) } : {}),
    ...(str(data.completed) ? { completed: str(data.completed) } : {}),
    ...(snoozed ? { snoozed } : {}),
    body,
    subtasks: subtaskProgress(body),
    ...(mtime !== undefined ? { mtime } : {}),
  }
}

function firstHeading(body: string): string {
  return /^#{1,6}\s+(.+)$/m.exec(body)?.[1]?.trim() ?? ''
}

function patchToFrontmatter(patch: TodoPatch): Record<string, string | number | string[] | null | undefined> {
  const out: Record<string, string | number | string[] | null | undefined> = {}
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue
    if (v === null) out[k] = null
    else if (k === 'tags') out[k] = (v as string[]).length ? (v as string[]) : null
    else out[k] = v as string | number
  }
  return out
}

/** Validates and cleans a patch; throws {@link TodoError} for a bad value. */
export function validatePatch(patch: TodoPatch): TodoPatch {
  const out: TodoPatch = {}
  if (patch.title !== undefined) {
    const t = (patch.title ?? '').replace(/\s+/g, ' ').trim()
    if (!t) throw new TodoError('A todo needs a title')
    if (t.length > 300) throw new TodoError('The title is too long (300 characters at most)')
    out.title = t
  }
  if (patch.status !== undefined) {
    if (patch.status !== null && patch.status !== 'open' && patch.status !== 'done') throw new TodoError('status must be "open" or "done"')
    out.status = patch.status ?? 'open'
  }
  if (patch.due !== undefined) {
    if (patch.due === null) out.due = null
    else {
      const d = normalizeDue(patch.due)
      if (!d) throw new TodoError(`Not a due date: "${patch.due}" (use YYYY-MM-DD or YYYY-MM-DDTHH:mm)`)
      out.due = d
    }
  }
  if (patch.priority !== undefined) {
    if (patch.priority === null) out.priority = null
    else {
      const p = normalizePriority(patch.priority)
      if (!p) throw new TodoError('priority must be 1 (high), 2 (medium) or 3 (low)')
      out.priority = p
    }
  }
  if (patch.tags !== undefined) {
    const tags: string[] = []
    for (const t of patch.tags ?? []) {
      const n = normalizeTag(t)
      if (!n) throw new TodoError(`Not a valid tag: "${t}" (letters, digits, _ - / only)`)
      if (!tags.includes(n)) tags.push(n)
    }
    out.tags = tags
  }
  if (patch.repeat !== undefined) {
    if (patch.repeat === null) out.repeat = null
    else {
      const r = normalizeRepeat(patch.repeat)
      if (!r) throw new TodoError(`Not a repeat rule: "${patch.repeat}" (daily, weekdays, weekly, monthly, yearly, every N days|weeks|months)`)
      out.repeat = r
    }
  }
  if (patch.estimate !== undefined) {
    if (patch.estimate === null) out.estimate = null
    else {
      const e = normalizeEstimate(patch.estimate)
      if (!e) throw new TodoError(`Not an estimate: "${patch.estimate}" (e.g. 30m, 1h, 1h30m)`)
      out.estimate = e
    }
  }
  if (patch.color !== undefined) {
    if (patch.color !== null && !(TODO_COLORS as readonly string[]).includes(patch.color)) throw new TodoError(`color must be one of ${TODO_COLORS.join(', ')}`)
    out.color = patch.color
  }
  if (patch.snoozed !== undefined) {
    if (patch.snoozed === null) out.snoozed = null
    else {
      const s = normalizeDue(patch.snoozed)
      if (!s) throw new TodoError(`Not a date: "${patch.snoozed}"`)
      out.snoozed = s.slice(0, 10)
    }
  }
  if (patch.created !== undefined) out.created = patch.created
  if (patch.completed !== undefined) out.completed = patch.completed
  return out
}

/** Writes a new todo note. */
export function serializeTodo(fields: TodoFields, body = ''): string {
  const patch = validatePatch({ ...fields, status: fields.status ?? 'open' })
  const ordered: Record<string, string | number | string[] | null | undefined> = { type: 'todo' }
  const fm = patchToFrontmatter(patch)
  for (const key of KEY_ORDER) if (key !== 'type' && fm[key] !== undefined && fm[key] !== null) ordered[key] = fm[key]
  const head = updateFrontmatter('', ordered)
  return body ? head + '\n' + body.replace(/^\n+/, '') : head
}

/** Applies a (validated) patch to a todo note's content, keeping everything else. */
export function updateTodoContent(content: string, patch: TodoPatch): string {
  return updateFrontmatter(content, { type: 'todo', ...patchToFrontmatter(validatePatch(patch)) })
}

// ── Dates ──────────────────────────────────────────────────────────────────

const DAY_MS = 86_400_000
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const pad = (n: number) => String(n).padStart(2, '0')

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}

export function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes())
}

/** Calendar days from `a` to `b` (DST-safe). */
export function dayDiff(a: Date, b: Date): number {
  return Math.round((startOfDay(b).getTime() - startOfDay(a).getTime()) / DAY_MS)
}

export function formatDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function formatDateTime(d: Date): string {
  return `${formatDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function hasTime(due: string): boolean {
  return due.length > 10
}

/** The due value as a local Date (midnight for a date-only value). */
export function dueToDate(due: string): Date {
  const m = DUE_RE.exec(due)!
  return new Date(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0)
}

/** When it's late: the due time, or the end of the day for a date-only value. */
export function dueDeadline(due: string): number {
  const d = dueToDate(due)
  return hasTime(due) ? d.getTime() : new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime() - 1
}

export function urgencyBucket(todo: Pick<Todo, 'due'>, now: Date): UrgencyBucket {
  if (!todo.due) return 'none'
  if (dueDeadline(todo.due) < now.getTime()) return 'overdue'
  const days = dayDiff(now, dueToDate(todo.due))
  if (days <= 0) return 'today'
  if (days === 1) return 'tomorrow'
  if (days < 7) return 'week'
  return 'later'
}

const shortWeekday = (d: Date) => WEEKDAYS[d.getDay()].slice(0, 3).replace(/^./, (c) => c.toUpperCase())
const shortMonth = (d: Date) => MONTHS[d.getMonth()].slice(0, 3).replace(/^./, (c) => c.toUpperCase())
const clock = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`

function span(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000))
  if (min < 60) return `${min}m`
  const h = Math.round(min / 60)
  if (h < 24) return `${h}h`
  return `${Math.round(h / 24)}d`
}

/** Absolute due text: `Fri 20 Dec 17:00`, `Fri 20 Dec 2027`. */
export function formatDue(due: string, now: Date): string {
  const d = dueToDate(due)
  const year = d.getFullYear() !== now.getFullYear() ? ` ${d.getFullYear()}` : ''
  return `${shortWeekday(d)} ${d.getDate()} ${shortMonth(d)}${year}${hasTime(due) ? ' ' + clock(d) : ''}`
}

/** Relative due text for a card: `in 3h`, `2d overdue`, `Tomorrow 17:00`, `Fri`, `20 Dec`. */
export function dueLabel(todo: Pick<Todo, 'due'>, now: Date): string {
  if (!todo.due) return ''
  const due = todo.due
  const d = dueToDate(due)
  const bucket = urgencyBucket(todo, now)
  const time = hasTime(due) ? ' ' + clock(d) : ''
  if (bucket === 'overdue') {
    if (!hasTime(due)) {
      const days = -dayDiff(now, d)
      return days === 1 ? 'Yesterday' : `${days}d overdue`
    }
    return `${span(now.getTime() - d.getTime())} overdue`
  }
  if (bucket === 'today') return hasTime(due) ? `in ${span(d.getTime() - now.getTime())}` : 'Today'
  if (bucket === 'tomorrow') return `Tomorrow${time}`
  if (bucket === 'week') return `${shortWeekday(d)}${time}`
  const year = d.getFullYear() !== now.getFullYear() ? ` ${d.getFullYear()}` : ''
  return `${d.getDate()} ${shortMonth(d)}${year}${time}`
}

/** How far ahead "due soon" looks: a reminder for anything due within a day. */
export const DUE_SOON_MS = 24 * 60 * 60 * 1000

/**
 * The todos that need attention now: open, not snoozed, and late, or due within a day (a timed
 * todo due in under 24 hours; a date-only one due today). `overdue` counts the late ones.
 */
export function dueSoon(todos: Pick<Todo, 'due' | 'status' | 'snoozed'>[], now: Date): { count: number; overdue: number } {
  let count = 0
  let overdue = 0
  for (const t of todos) {
    if (t.status !== 'open' || !t.due || isSnoozed(t, now)) continue
    const bucket = urgencyBucket(t, now)
    if (bucket === 'overdue') {
      count++
      overdue++
    } else if (hasTime(t.due) ? dueToDate(t.due).getTime() - now.getTime() < DUE_SOON_MS : bucket === 'today') {
      count++
    }
  }
  return { count, overdue }
}

/** True while the todo is snoozed (hidden until `snoozed`). */
export function isSnoozed(todo: Pick<Todo, 'snoozed' | 'status'>, now: Date): boolean {
  return todo.status === 'open' && !!todo.snoozed && todo.snoozed > formatDate(now)
}

// ── Recurrence ─────────────────────────────────────────────────────────────

function addMonthsClamped(d: Date, months: number, anchorDay: number): Date {
  const y = d.getFullYear()
  const m = d.getMonth() + months
  const last = new Date(y, m + 1, 0).getDate()
  return new Date(y, m, Math.min(anchorDay, last), d.getHours(), d.getMinutes())
}

/**
 * The next due value of a repeating todo: the first occurrence after both the
 * current due day and today (so finishing early doesn't land on the same day,
 * and finishing late skips the missed ones). Keeps the time of day.
 */
export function nextOccurrence(due: string, repeat: string, now: Date): string {
  const base = dueToDate(due)
  const floor = Math.max(startOfDay(base).getTime(), startOfDay(now).getTime())
  const after = (d: Date) => startOfDay(d).getTime() > floor
  const fmt = (d: Date) => (hasTime(due) ? formatDateTime(d) : formatDate(d))
  const rule = normalizeRepeat(repeat)
  if (!rule) throw new TodoError(`Not a repeat rule: "${repeat}"`)

  if (rule === 'weekdays') {
    const start = new Date(floor)
    let d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1, base.getHours(), base.getMinutes())
    while (d.getDay() === 0 || d.getDay() === 6) d = addDays(d, 1)
    return fmt(d)
  }
  const m = /^every (\d+) (days|weeks|months|years)$/.exec(rule)
  const [n, unit] = m
    ? [parseInt(m[1], 10), m[2]]
    : ({ daily: [1, 'days'], weekly: [1, 'weeks'], monthly: [1, 'months'], yearly: [1, 'years'] } as Record<string, [number, string]>)[rule]
  if (unit === 'days' || unit === 'weeks') {
    const step = unit === 'days' ? n : n * 7
    const behind = dayDiff(base, new Date(floor))
    const k = Math.max(1, Math.floor(behind / step) + 1)
    return fmt(addDays(base, k * step))
  }
  const months = unit === 'months' ? n : n * 12
  for (let k = 1; k < 2400; k++) {
    const d = addMonthsClamped(base, k * months, base.getDate())
    if (after(d)) return fmt(d)
  }
  throw new TodoError('Could not work out the next date')
}

/** The patch that completes a todo: a repeating one with a due date moves on and stays open. */
export function completionPatch(todo: Pick<Todo, 'due' | 'repeat'>, now: Date): { patch: TodoPatch; nextDue?: string } {
  const completed = now.toISOString()
  if (todo.repeat && todo.due) {
    const nextDue = nextOccurrence(todo.due, todo.repeat, now)
    return { patch: { status: 'open', due: nextDue, completed, snoozed: null }, nextDue }
  }
  return { patch: { status: 'done', completed, snoozed: null } }
}

export const REOPEN_PATCH: TodoPatch = { status: 'open', completed: null }

/** True when a patch completes one round of a repeating todo: it stays open, with a new due date, stamped completed. */
export function startsNextRound(patch: TodoPatch): boolean {
  return patch.status === 'open' && typeof patch.completed === 'string' && typeof patch.due === 'string'
}

/**
 * Applies a patch to a todo note. When it starts a repeating todo's next round, the steps are
 * unticked as well, so the next round starts fresh. Every way of completing a todo goes through
 * this (the board, `todo done` / `todo edit --status`, `complete_todo` / `update_todo`, a tick).
 */
export function applyTodoPatch(content: string, patch: TodoPatch): string {
  const next = updateTodoContent(content, patch)
  return startsNextRound(patch) ? untickSubtasks(next) : next
}

// ── Sorting and filtering ──────────────────────────────────────────────────

const bucketRank = (b: UrgencyBucket) => URGENCY_BUCKETS.indexOf(b)
const prio = (t: Todo) => t.priority ?? 4
const dueKey = (t: Todo) => (t.due ? dueDeadline(t.due) : Number.POSITIVE_INFINITY)

/**
 * Sorts todos for display. The input is taken to be in manual order (the
 * folder's saved order), which also breaks every tie. Stable; returns a copy.
 */
export function sortTodos(todos: Todo[], mode: TodoSort, now: Date): Todo[] {
  const indexed = todos.map((t, i) => ({ t, i }))
  const cmp: Record<TodoSort, (a: Todo, b: Todo) => number> = {
    manual: () => 0,
    urgency: (a, b) => bucketRank(urgencyBucket(a, now)) - bucketRank(urgencyBucket(b, now)) || prio(a) - prio(b) || dueKey(a) - dueKey(b),
    due: (a, b) => dueKey(a) - dueKey(b) || prio(a) - prio(b),
    created: (a, b) => (b.created ?? '').localeCompare(a.created ?? ''),
    priority: (a, b) => prio(a) - prio(b) || dueKey(a) - dueKey(b),
  }
  const by = cmp[mode] ?? cmp.manual
  return indexed.sort((x, y) => by(x.t, y.t) || x.i - y.i).map((x) => x.t)
}

/** Done todos, most recently completed first. */
export function sortDone(todos: Todo[]): Todo[] {
  return todos
    .map((t, i) => ({ t, i }))
    .sort((x, y) => (y.t.completed ?? '').localeCompare(x.t.completed ?? '') || x.i - y.i)
    .map((x) => x.t)
}

export interface TodoFilter {
  /** Default `open`. */
  status?: TodoStatus | 'all'
  tags?: string[]
  /** How several tags combine. Default `any`. */
  match?: 'any' | 'all'
  /** Include todos with no tag (alongside `tags`, or alone). */
  untagged?: boolean
  /** Case-insensitive, over title, body and tags. */
  text?: string
  /** Only todos due by: `overdue`, `today` (incl. overdue), `week` (the next 7 days, incl. overdue). */
  when?: 'overdue' | 'today' | 'week'
  /** Show snoozed todos too. Default false. */
  includeSnoozed?: boolean
}

export function filterTodos(todos: Todo[], f: TodoFilter, now: Date): Todo[] {
  const status = f.status ?? 'open'
  const tags = (f.tags ?? []).map((t) => normalizeTag(t) ?? t.toLowerCase())
  const text = f.text?.trim().toLowerCase()
  const tagFilter = tags.length > 0 || !!f.untagged
  return todos.filter((t) => {
    if (status !== 'all' && t.status !== status) return false
    if (!f.includeSnoozed && isSnoozed(t, now)) return false
    if (tagFilter) {
      const untaggedHit = !!f.untagged && t.tags.length === 0
      const tagHit = tags.length > 0 && (f.match === 'all' ? tags.every((x) => t.tags.includes(x)) : tags.some((x) => t.tags.includes(x)))
      if (!untaggedHit && !tagHit) return false
    }
    if (f.when) {
      const b = urgencyBucket(t, now)
      const ok = f.when === 'overdue' ? b === 'overdue' : f.when === 'today' ? b === 'overdue' || b === 'today' : b !== 'later' && b !== 'none'
      if (!ok) return false
    }
    if (text && !`${t.title}\n${t.body}\n${t.tags.join(' ')}`.toLowerCase().includes(text)) return false
    return true
  })
}

/** Every tag with how many of `todos` carry it, by name. */
export function allTags(todos: Todo[]): { tag: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const t of todos) for (const tag of t.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => a.tag.localeCompare(b.tag))
}

// ── Quick add ──────────────────────────────────────────────────────────────

export interface QuickAdd {
  title: string
  due?: string
  priority?: TodoPriority
  tags: string[]
  repeat?: string
  estimate?: string
}

const WEEKDAY_ALIASES: Record<string, number> = {}
WEEKDAYS.forEach((w, i) => {
  WEEKDAY_ALIASES[w] = i
  WEEKDAY_ALIASES[w.slice(0, 3)] = i
})
WEEKDAY_ALIASES.tues = 2
WEEKDAY_ALIASES.thur = 4
WEEKDAY_ALIASES.thurs = 4
const MONTH_ALIASES: Record<string, number> = {}
MONTHS.forEach((m, i) => {
  MONTH_ALIASES[m] = i
  MONTH_ALIASES[m.slice(0, 3)] = i
})
MONTH_ALIASES.sept = 8

/** The coming `weekday` (today counts when `includeToday`). */
function comingWeekday(now: Date, weekday: number, includeToday: boolean): Date {
  let diff = (weekday - now.getDay() + 7) % 7
  if (diff === 0 && !includeToday) diff = 7
  return addDays(startOfDay(now), diff)
}

function parseClock(tokens: string[], i: number): { h: number; m: number; used: number } | null {
  const t = tokens[i]?.toLowerCase()
  if (!t) return null
  if (t === 'noon') return { h: 12, m: 0, used: 1 }
  if (t === 'midnight') return { h: 0, m: 0, used: 1 }
  let m = /^(\d{1,2})(?::(\d{2}))?(am|pm)$/.exec(t)
  if (m) return to24(+m[1], m[2] ? +m[2] : 0, m[3], 1)
  m = /^(\d{1,2})(?::(\d{2}))?$/.exec(t)
  const next = tokens[i + 1]?.toLowerCase()
  if (m && (next === 'am' || next === 'pm')) return to24(+m[1], m[2] ? +m[2] : 0, next, 2)
  m = /^(\d{1,2}):(\d{2})$/.exec(t)
  if (m && +m[1] < 24 && +m[2] < 60) return { h: +m[1], m: +m[2], used: 1 }
  return null
}

function to24(h: number, m: number, ampm: string, used: number): { h: number; m: number; used: number } | null {
  if (h < 1 || h > 12 || m > 59) return null
  return { h: (h % 12) + (ampm === 'pm' ? 12 : 0), m, used }
}

function parseDateAt(tokens: string[], i: number, now: Date): { date: Date; used: number; repeat?: string } | null {
  const t = tokens[i]?.toLowerCase()
  if (!t) return null
  const next = tokens[i + 1]?.toLowerCase()
  const today = startOfDay(now)
  if (t === 'today' || t === 'tonight') return { date: today, used: 1 }
  if (t === 'tomorrow' || t === 'tmrw' || t === 'tmr') return { date: addDays(today, 1), used: 1 }
  if (t === 'yesterday') return { date: addDays(today, -1), used: 1 }
  if (t in WEEKDAY_ALIASES) return { date: comingWeekday(now, WEEKDAY_ALIASES[t], false), used: 1 }
  if (t === 'next' && next) {
    if (next === 'week') return { date: comingWeekday(now, 1, false), used: 2 }
    if (next === 'month') return { date: new Date(now.getFullYear(), now.getMonth() + 1, 1), used: 2 }
    if (next === 'year') return { date: new Date(now.getFullYear() + 1, 0, 1), used: 2 }
    if (next in WEEKDAY_ALIASES) {
      // The weekday in next week (weeks start on Monday).
      const mondayNext = comingWeekday(now, 1, false)
      const offset = (WEEKDAY_ALIASES[next] + 6) % 7
      return { date: addDays(mondayNext, offset), used: 2 }
    }
  }
  if (t === 'in' && next) {
    const amount = /^(\d{1,3})([a-z]*)$/.exec(next)
    if (amount) {
      const n = +amount[1]
      let unit = amount[2]
      let used = 2
      if (!unit && tokens[i + 2]) {
        unit = tokens[i + 2].toLowerCase()
        used = 3
      }
      if (/^(d|days?)$/.test(unit)) return { date: addDays(today, n), used }
      if (/^(w|wks?|weeks?)$/.test(unit)) return { date: addDays(today, n * 7), used }
      if (/^(mo|months?)$/.test(unit)) return { date: addMonthsClamped(today, n, today.getDate()), used }
      if (/^(h|hrs?|hours?)$/.test(unit)) return { date: new Date(now.getTime() + n * 3_600_000), used, repeat: 'time' }
      if (/^(m|mins?|minutes?)$/.test(unit)) return { date: new Date(now.getTime() + n * 60_000), used, repeat: 'time' }
    }
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t)
  if (iso && normalizeDue(t)) return { date: new Date(+iso[1], +iso[2] - 1, +iso[3]), used: 1 }
  // "dec 20", "20 dec", "december 20th"
  const day = (s: string | undefined) => {
    const m = s ? /^(\d{1,2})(st|nd|rd|th)?,?$/.exec(s) : null
    return m && +m[1] >= 1 && +m[1] <= 31 ? +m[1] : null
  }
  const withYear = (month: number, d: number) => {
    let date = new Date(now.getFullYear(), month, d)
    if (date.getMonth() !== month) return null
    if (date.getTime() < today.getTime()) date = new Date(now.getFullYear() + 1, month, d)
    return date
  }
  if (t.replace(/,$/, '') in MONTH_ALIASES && day(next) !== null) {
    const date = withYear(MONTH_ALIASES[t.replace(/,$/, '')], day(next)!)
    if (date) return { date, used: 2 }
  }
  if (day(t) !== null && next && next.replace(/,$/, '') in MONTH_ALIASES) {
    const date = withYear(MONTH_ALIASES[next.replace(/,$/, '')], day(t)!)
    if (date) return { date, used: 2 }
  }
  return null
}

function parseEvery(tokens: string[], i: number, now: Date): { repeat: string; used: number; date?: Date } | null {
  if (tokens[i]?.toLowerCase() !== 'every') return null
  const a = tokens[i + 1]?.toLowerCase()
  const b = tokens[i + 2]?.toLowerCase()
  if (!a) return null
  if (a in WEEKDAY_ALIASES) return { repeat: 'weekly', used: 2, date: comingWeekday(now, WEEKDAY_ALIASES[a], true) }
  if (b && /^\d{1,3}$/.test(a)) {
    const r = normalizeRepeat(`every ${a} ${b}`)
    if (r) return { repeat: r, used: 3 }
  }
  const r = normalizeRepeat(a)
  if (r) return { repeat: r, used: 2 }
  return null
}

const FILLERS = new Set(['on', 'by', 'due', 'at', '@'])

/**
 * Parses a quick-add line: `Pay rent fri 5pm #home !1 every month ~15m`.
 * Recognised words are taken out of the title; the rest is the title.
 *
 * - `#tag` → tag; `!1` `!2` `!3` (or `!high` …) → priority; `~30m` `~1h30m` → estimate
 * - dates: `today` `tomorrow` `mon`…`sunday` `next week|month|fri` `in 3 days|2 weeks|4h` `2026-12-20` `dec 20` `20 dec`
 * - times: `5pm` `5:30 pm` `17:00` `noon` (a time alone means today, or tomorrow once it has passed)
 * - repeat: `every day|weekday|week|month|year|monday|3 days`
 * - `on` / `by` / `due` / `at` before a date or time are dropped too
 */
export function parseQuickAdd(text: string, now: Date): QuickAdd {
  const tokens = text.trim().split(/\s+/).filter(Boolean)
  const keep: string[] = []
  const tags: string[] = []
  let priority: TodoPriority | undefined
  let estimate: string | undefined
  let repeat: string | undefined
  let date: Date | undefined
  let exact: Date | undefined // a date with a time already in it ("in 3h")
  let time: { h: number; m: number } | undefined

  for (let i = 0; i < tokens.length; ) {
    const tok = tokens[i]
    const low = tok.toLowerCase()
    if (/^#\S/.test(tok) && normalizeTag(tok)) {
      const tag = normalizeTag(tok)!
      if (!tags.includes(tag)) tags.push(tag)
      i++
      continue
    }
    if (/^!/.test(tok) && normalizePriority(tok)) {
      priority = normalizePriority(tok)
      i++
      continue
    }
    if (/^~/.test(tok) && normalizeEstimate(tok)) {
      estimate = normalizeEstimate(tok)
      i++
      continue
    }
    const every = parseEvery(tokens, i, now)
    if (every) {
      repeat = every.repeat
      if (every.date && !date) date = every.date
      i += every.used
      continue
    }
    const filler = FILLERS.has(low) ? 1 : 0
    const d = parseDateAt(tokens, i + filler, now)
    if (d && !date && !exact) {
      if (d.repeat === 'time') exact = d.date
      else date = d.date
      i += filler + d.used
      continue
    }
    const c = parseClock(tokens, i + filler)
    if (c && !time && !exact) {
      time = { h: c.h, m: c.m }
      i += filler + c.used
      continue
    }
    keep.push(tok)
    i++
  }

  let due: string | undefined
  if (exact) due = formatDateTime(exact)
  else if (date || time) {
    let base = date ?? startOfDay(now)
    if (!date && time) {
      const candidate = new Date(base.getFullYear(), base.getMonth(), base.getDate(), time.h, time.m)
      if (candidate.getTime() <= now.getTime()) base = addDays(base, 1)
    }
    due = time ? formatDateTime(new Date(base.getFullYear(), base.getMonth(), base.getDate(), time.h, time.m)) : formatDate(base)
  } else if (repeat) {
    // A repeating todo needs a first date: today (the next weekday for "every weekday").
    let d = startOfDay(now)
    if (repeat === 'weekdays') while (d.getDay() === 0 || d.getDay() === 6) d = addDays(d, 1)
    due = formatDate(d)
  }

  return {
    title: keep.join(' '),
    ...(due ? { due } : {}),
    ...(priority ? { priority } : {}),
    tags,
    ...(repeat ? { repeat } : {}),
    ...(estimate ? { estimate } : {}),
  }
}

/**
 * Reads a due value given as text: `YYYY-MM-DD[THH:mm]`, or anything quick-add
 * understands as a date/time ("fri 5pm", "tomorrow", "in 3 days").
 */
export function parseDueText(text: string, now: Date): string | undefined {
  const exact = normalizeDue(text)
  if (exact) return exact
  const q = parseQuickAdd(text, now)
  return q.title === '' && q.due ? q.due : undefined
}

// ── Output shared by the CLI and MCP ───────────────────────────────────────

/** What `--json` and the MCP tools return for one todo. */
export function todoJson(t: Todo, now: Date) {
  return {
    id: t.id,
    path: t.path,
    title: t.title,
    status: t.status,
    ...(t.due ? { due: t.due, dueLabel: dueLabel(t, now) } : {}),
    urgency: urgencyBucket(t, now),
    ...(t.priority ? { priority: t.priority } : {}),
    tags: t.tags,
    ...(t.repeat ? { repeat: t.repeat } : {}),
    ...(t.estimate ? { estimate: t.estimate } : {}),
    ...(t.color ? { color: t.color } : {}),
    ...(t.snoozed ? { snoozed: t.snoozed } : {}),
    ...(t.subtasks.total ? { subtasks: t.subtasks } : {}),
    ...(t.created ? { created: t.created } : {}),
    ...(t.completed ? { completed: t.completed } : {}),
  }
}

/** One line: `3. [ ] Pay rent  · in 3h · !1 · #home #finance · ↻ monthly · ~30m · 1/2  (7f3k9q)`. */
export function formatTodoLine(t: Todo, now: Date, n?: number): string {
  const parts = [`${n !== undefined ? `${n}. ` : ''}[${t.status === 'done' ? 'x' : ' '}] ${t.title}`]
  if (t.due) parts.push(t.status === 'done' ? formatDue(t.due, now) : `${dueLabel(t, now)}${urgencyBucket(t, now) === 'overdue' ? '' : ` (${formatDue(t.due, now)})`}`)
  if (t.priority) parts.push(`!${t.priority}`)
  if (t.tags.length) parts.push(t.tags.map((x) => `#${x}`).join(' '))
  if (t.repeat) parts.push(`repeats ${t.repeat}`)
  if (t.estimate) parts.push(`~${t.estimate}`)
  if (t.subtasks.total) parts.push(`${t.subtasks.done}/${t.subtasks.total} subtasks`)
  if (t.snoozed && isSnoozed(t, now)) parts.push(`snoozed until ${t.snoozed}`)
  return `${parts.join(' · ')}  (${t.id})`
}

// ── User input → patch (shared by `todo edit` and `update_todo`) ───────────

/** An edit as a user gives it: text values, `null` (or `"none"`) to clear a field. */
export interface TodoEditInput {
  title?: string
  /** `YYYY-MM-DD[THH:mm]` or a phrase ("fri 5pm"). */
  due?: string | null
  priority?: string | number | null
  /** Replaces every tag. */
  tags?: string[]
  addTags?: string[]
  removeTags?: string[]
  repeat?: string | null
  estimate?: string | null
  color?: string | null
  /** Hide until this day: a date or a phrase ("tomorrow", "mon"). */
  snooze?: string | null
  status?: TodoStatus
}

const cleared = (v: unknown): v is null => v === null || (typeof v === 'string' && /^(none|null|-)?$/i.test(v.trim()))

/** Turns an edit into a validated patch for `current`. Throws {@link TodoError}. */
export function editPatch(input: TodoEditInput, current: Pick<Todo, 'tags' | 'due' | 'repeat' | 'status'>, now: Date): TodoPatch {
  const patch: TodoPatch = {}
  if (input.title !== undefined) patch.title = input.title
  if (input.due !== undefined) {
    if (cleared(input.due)) patch.due = null
    else {
      const due = parseDueText(input.due, now)
      if (!due) throw new TodoError(`Not a due date: "${input.due}" (try 2026-12-20, 2026-12-20T17:00, "fri 5pm", "tomorrow")`)
      patch.due = due
    }
  }
  if (input.priority !== undefined) {
    if (cleared(input.priority)) patch.priority = null
    else {
      const p = normalizePriority(input.priority)
      if (!p) throw new TodoError('priority must be 1 (high), 2 (medium) or 3 (low)')
      patch.priority = p
    }
  }
  if (input.tags !== undefined || input.addTags?.length || input.removeTags?.length) {
    const norm = (list: string[] | undefined) =>
      (list ?? []).map((t) => {
        const n = normalizeTag(t)
        if (!n) throw new TodoError(`Not a valid tag: "${t}" (letters, digits, _ - / only)`)
        return n
      })
    const remove = new Set(norm(input.removeTags))
    const base = input.tags !== undefined ? norm(input.tags) : current.tags
    patch.tags = [...new Set([...base, ...norm(input.addTags)])].filter((t) => !remove.has(t))
  }
  if (input.repeat !== undefined) patch.repeat = cleared(input.repeat) ? null : input.repeat
  if (input.estimate !== undefined) patch.estimate = cleared(input.estimate) ? null : input.estimate
  if (input.color !== undefined) patch.color = cleared(input.color) ? null : (input.color.toLowerCase() as TodoColor)
  if (input.snooze !== undefined) {
    if (cleared(input.snooze)) patch.snoozed = null
    else {
      const d = parseDueText(input.snooze, now)
      if (!d) throw new TodoError(`Not a date: "${input.snooze}"`)
      patch.snoozed = d.slice(0, 10)
    }
  }
  if (input.status === 'done' && current.status !== 'done') {
    // Same as completing it: a repeating todo moves to its next date (using any new due/repeat given here).
    const due = patch.due === undefined ? current.due : patch.due ?? undefined
    const repeat = patch.repeat === undefined ? current.repeat : patch.repeat ?? undefined
    Object.assign(patch, completionPatch({ due, repeat: repeat ? normalizeRepeat(repeat) : undefined }, now).patch)
  } else if (input.status === 'open' && current.status !== 'open') Object.assign(patch, REOPEN_PATCH)
  return validatePatch(patch)
}

export interface TodoQuery extends TodoFilter {
  /** Order of open todos. Default `urgency`. Done ones always come last, most recently completed first. */
  sort?: TodoSort
}

/** Filter + sort, as `todo ls` and `list_todos` show them. */
export function queryTodos(todos: Todo[], q: TodoQuery, now: Date): Todo[] {
  const hits = filterTodos(todos, q, now)
  const open = sortTodos(hits.filter((t) => t.status === 'open'), q.sort ?? 'urgency', now)
  return [...open, ...sortDone(hits.filter((t) => t.status === 'done'))]
}

// ── Adding (shared by the app's quick add, `todo add` and `add_todo`) ─────

export interface AddTodoInput {
  /** Quick-add text: `Pay rent fri 5pm #home !1`. Explicit fields below override what it parses. */
  text?: string
  title?: string
  /** `YYYY-MM-DD[THH:mm]` or a phrase ("fri 5pm"). */
  due?: string
  priority?: string | number
  tags?: string[]
  repeat?: string
  estimate?: string
  color?: string
  /** Markdown body (details, `- [ ]` subtasks). */
  note?: string
}

/** Validates an add without writing anything: the fields the new todo will get. Throws {@link TodoError}. */
export function addFields(input: AddTodoInput, now: Date): TodoFields {
  const quick = input.text ? parseQuickAdd(input.text, now) : undefined
  let due = quick?.due
  if (input.due !== undefined && input.due !== '') {
    due = parseDueText(input.due, now)
    if (!due) throw new TodoError(`Not a due date: "${input.due}" (try 2026-12-20, 2026-12-20T17:00, "fri 5pm", "tomorrow")`)
  }
  let priority = quick?.priority
  if (input.priority !== undefined && input.priority !== '') {
    priority = normalizePriority(input.priority)
    if (!priority) throw new TodoError('priority must be 1 (high), 2 (medium) or 3 (low)')
  }
  const fields: TodoFields = {
    title: (input.title ?? quick?.title ?? '').trim(),
    due,
    priority,
    tags: [...new Set([...(quick?.tags ?? []), ...(input.tags ?? [])])],
    repeat: input.repeat || quick?.repeat,
    estimate: input.estimate || quick?.estimate,
    color: (input.color?.toLowerCase() || undefined) as TodoFields['color'],
    created: now.toISOString(),
  }
  if (!fields.title) throw new TodoError(input.text ? `"${input.text}" leaves no title once the date, tags and priority are taken out` : 'A todo needs a title')
  validatePatch(fields) // throws on a bad repeat/estimate/colour/tag
  return fields
}

