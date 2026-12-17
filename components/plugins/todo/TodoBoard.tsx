'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DndContext, MouseSensor, TouchSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { Archive, ChevronRight, Clock, Flag, Hash, Loader2, Plus, Repeat, Search, Timer, X } from 'lucide-react'
import {
  BUCKET_LABELS,
  URGENCY_BUCKETS,
  addDays,
  allTags,
  dueLabel,
  filterTodos,
  formatDate,
  parseQuickAdd,
  sortDone,
  sortTodos,
  startOfDay,
  urgencyBucket,
  type Todo,
  type TodoSort,
} from '@/connected-lib/src/todo'
import type { TodoModel } from './todoModel'
import TodoCard from './TodoCard'
import { openPlace, readViewPrefs, useIsPhone, writeViewPrefs, type TodoViewPrefs } from './todoView'
import { Presence } from '@/lib/presence'

interface Props {
  model: TodoModel
  /** Subscribe to note changes (`ctx.notes.onChange`); returns an unsubscribe. */
  subscribe: (listener: (change: { path?: string }) => void) => () => void
  /** Closes the page (desktop). */
  onClose: () => void
}

const SORT_LABELS: Record<TodoSort, string> = { urgency: 'Urgency', manual: 'My order', due: 'Due date', created: 'Newest', priority: 'Priority' }
/** For inputs whose frame shows focus already (the global :focus-visible ring would draw a second one). */
const NO_RING = { outline: 'none' } as const
const SORT_LOCK_MESSAGE = 'Switch the sort to "My order" to rearrange todos.'

/** Live preview of what quick add will set. */
function QuickAddPreview({ text, now }: { text: string; now: Date }) {
  const q = useMemo(() => (text.trim() ? parseQuickAdd(text, now) : null), [text, now])
  if (!q || (!q.due && !q.priority && !q.tags.length && !q.repeat && !q.estimate)) return null
  const chip = 'inline-flex items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--accent)_14%,transparent)] px-2 py-0.5'
  return (
    <div className="flex flex-wrap gap-1.5 text-xs text-[var(--fg)]" data-testid="todo-quick-preview">
      {q.due && <span className={chip}><Clock size={11} />{dueLabel({ due: q.due }, now)}</span>}
      {q.priority && <span className={chip}><Flag size={11} />P{q.priority}</span>}
      {q.tags.map((t) => <span key={t} className={chip}><Hash size={11} />{t}</span>)}
      {q.repeat && <span className={chip}><Repeat size={11} />{q.repeat}</span>}
      {q.estimate && <span className={chip}><Timer size={11} />{q.estimate}</span>}
    </div>
  )
}

/**
 * The Todo board: a quick-add line, sort and tag filters, and a grid of equal-size cards (one column
 * on a phone). Tags filter the board; they are not pages. "My order" is the board's own order,
 * shared with the CLI and MCP (the `Todos` folder's saved order); dragging works only there.
 */
export default function TodoBoard({ model, subscribe, onClose }: Props) {
  const todos = model.use((s) => s.todos)
  const loaded = model.use((s) => s.loaded)
  const loading = model.use((s) => s.loading)
  const loadError = model.use((s) => s.loadError)
  const error = model.use((s) => s.error)
  const undo = model.use((s) => s.undo)
  const nowMs = model.use((s) => s.now)
  const shared = model.use((s) => s.shared)
  const now = useMemo(() => new Date(nowMs), [nowMs])
  const phone = useIsPhone()

  const [prefs, setPrefsState] = useState<TodoViewPrefs>(readViewPrefs)
  const setPrefs = (patch: Partial<TodoViewPrefs>) =>
    setPrefsState((p) => {
      const next = { ...p, ...patch }
      writeViewPrefs(next)
      return next
    })
  const [text, setText] = useState('')
  const [filterText, setFilterText] = useState('')
  /** The card that has focus: edited in place, its options showing. */
  const [expandedPath, setExpandedPath] = useState<string | null>(null)
  // How many columns the desktop grid has now (every group's grid is as wide): an open card takes
  // two of them, so its place is worked out here, in the same render as its neighbours move.
  const [cols, setCols] = useState(1)
  const gridObserver = useRef<ResizeObserver | null>(null)
  const gridRef = useCallback((el: HTMLDivElement | null) => {
    if (!el || typeof ResizeObserver === 'undefined') return
    // A grid that is gone (the board re-rendered) still reports once, with no columns: skip it.
    const columnsOf = (grid: Element): number | null => {
      if (!grid.isConnected) return null
      const tracks = getComputedStyle(grid).gridTemplateColumns
      return tracks && tracks !== 'none' ? tracks.split(' ').filter(Boolean).length : null
    }
    const first = columnsOf(el)
    if (first) setCols(first)
    gridObserver.current ??= new ResizeObserver((entries) => {
      for (const entry of entries) {
        const n = columnsOf(entry.target)
        if (n) setCols(n)
        else if (!entry.target.isConnected) gridObserver.current?.unobserve(entry.target)
      }
    })
    gridObserver.current.observe(el)
  }, [])
  useEffect(() => () => gridObserver.current?.disconnect(), [])
  const [doneOpen, setDoneOpen] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [sheet, setSheet] = useState(false)
  const quickRef = useRef<HTMLInputElement>(null)
  const filterRef = useRef<HTMLInputElement>(null)
  const justDragged = useRef(false)

  // Load on first show, follow changes from anywhere (editor saves, sync, the CLI via sync), tick the clock.
  useEffect(() => {
    void model.load()
    const off = subscribe((c) => {
      if (!c.path || c.path.startsWith(`${model.folder}/`)) model.reloadSoon()
    })
    const timer = setInterval(() => model.tick(), 60_000)
    return () => {
      off()
      clearInterval(timer)
    }
  }, [model, subscribe])

  // n: new todo, /: filter (when not typing somewhere).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (e.ctrlKey || e.metaKey || e.altKey || (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable))) return
      if (e.key === 'n') {
        e.preventDefault()
        if (phone) setSheet(true)
        else quickRef.current?.focus()
      } else if (e.key === '/') {
        e.preventDefault()
        filterRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [phone])

  // Escape (or the phone's Back) closes the quick-add sheet.
  useEffect(() => {
    if (!sheet) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setSheet(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sheet])

  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 3500)
    return () => clearTimeout(t)
  }, [notice])

  const openTodos = useMemo(() => todos.filter((t) => t.status === 'open'), [todos])
  const tagCounts = useMemo(() => allTags(openTodos), [openTodos])
  const knownTags = useMemo(() => tagCounts.map((t) => t.tag), [tagCounts])
  const activeTags = prefs.tags.filter((t) => knownTags.includes(t))
  const filter = { tags: activeTags, match: prefs.match, untagged: prefs.untagged, text: filterText }
  const shown = useMemo(() => sortTodos(filterTodos(todos, { ...filter, status: 'open' }, now), prefs.sort, now), [todos, now, prefs.sort, activeTags.join(','), prefs.match, prefs.untagged, filterText]) // eslint-disable-line react-hooks/exhaustive-deps
  const doneList = useMemo(() => sortDone(filterTodos(todos, { ...filter, status: 'done' }, now)), [todos, now, activeTags.join(','), prefs.match, prefs.untagged, filterText]) // eslint-disable-line react-hooks/exhaustive-deps
  const overdue = openTodos.filter((t) => urgencyBucket(t, now) === 'overdue').length
  const snoozedCount = openTodos.length - filterTodos(openTodos, { includeSnoozed: false }, now).length

  const submit = async () => {
    const typed = text
    if (!typed.trim()) return
    // Clear at once (the card shows at once too), so a next todo can be typed while this one saves.
    setText('')
    setSheet(false)
    const added = await model.add({ text: typed })
    // A refused or failed add gives the text back, unless something new was typed meanwhile.
    if (!added) setText((now) => (now ? now : typed))
  }

  const toggle = (t: Todo) => (t.status === 'done' ? model.reopen(t) : model.complete(t))
  const snooze = (t: Todo) => model.update(t, { snoozed: formatDate(addDays(startOfDay(new Date()), 1)) })

  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 5 } }), useSensor(TouchSensor, { activationConstraint: { delay: 600, tolerance: 8 } }))
  const onDragEnd = useCallback(
    (e: DragEndEvent) => {
      justDragged.current = true
      setTimeout(() => (justDragged.current = false), 0)
      const from = todos.find((t) => t.path === e.active.id)
      const to = e.over ? todos.find((t) => t.path === e.over!.id) : undefined
      if (!from || !to || from.path === to.path) return
      if (prefs.sort !== 'manual') return setNotice(SORT_LOCK_MESSAGE)
      void model.reorder(from, to)
    },
    [todos, prefs.sort, model],
  )

  // A card that left the board (snoozed, done and hidden, removed, filtered out) loses its focus.
  const visiblePaths = useMemo(() => new Set([...shown, ...(prefs.showDone && doneOpen ? doneList : [])].map((t) => t.path)), [shown, doneList, prefs.showDone, doneOpen])
  useEffect(() => {
    if (expandedPath && !visiblePaths.has(expandedPath)) setExpandedPath(null)
  }, [expandedPath, visiblePaths])

  const card = (t: Todo, index: number) => (
    <TodoCard
      key={t.path}
      todo={t}
      now={now}
      draggable
      phone={phone}
      expanded={expandedPath === t.path}
      gridPlace={!phone && expandedPath === t.path ? openPlace(index, cols) : undefined}
      allTags={knownTags}
      onExpand={() => !justDragged.current && setExpandedPath(t.path)}
      onCollapse={() => setExpandedPath((p) => (p === t.path ? null : p))}
      onToggle={() => void toggle(t)}
      onSnooze={() => void snooze(t)}
      onPatch={(patch) => void model.update(t, patch)}
      onSetBody={(body) => void model.setBody(t, body)}
      onToggleStep={(i) => void model.toggleStep(t, i)}
      onTickSteps={(body, finishes) => {
        if (finishes) setExpandedPath(null)
        void model.tickSteps(t, body)
      }}
      onOpenNote={() => {
        setExpandedPath(null)
        model.open(t)
      }}
      onDelete={() => {
        setExpandedPath(null)
        void model.remove(t)
      }}
      sharing={
        model.canShare
          ? { link: shared[t.path], onShare: () => model.share(t), onUnshare: () => void model.unshare(t) }
          : undefined
      }
    />
  )
  const grid = (list: Todo[]) => (
    <div
      ref={phone ? undefined : gridRef}
      data-todo-grid=""
      className={phone ? 'flex flex-col gap-3' : 'grid gap-3 grid-cols-[repeat(auto-fill,minmax(13.5rem,1fr))]'}
    >
      {list.map(card)}
    </div>
  )

  const groups = prefs.sort === 'urgency' ? URGENCY_BUCKETS.map((b) => ({ bucket: b, list: shown.filter((t) => urgencyBucket(t, now) === b) })).filter((g) => g.list.length) : null

  const tagChip = (active: boolean) =>
    `shrink-0 inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors ${active ? 'border-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_15%,transparent)] text-[var(--fg)]' : 'border-[var(--border)] text-[var(--icon)] hover:bg-[var(--tab-hover)]'}`

  const quickInput = (autoFocus = false) => (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 focus-within:border-[var(--accent)]">
        <Plus size={16} className="text-[var(--icon-muted)] shrink-0" />
        <input
          ref={quickRef}
          autoFocus={autoFocus}
          value={text}
          data-testid="todo-quick-add"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void submit()
            if (e.key === 'Escape') {
              setText('')
              setSheet(false)
              ;(e.target as HTMLInputElement).blur()
            }
          }}
          placeholder='Add a todo: "Pay rent fri 5pm #home !1"'
          className="flex-1 min-w-0 bg-transparent py-2 text-sm"
          style={NO_RING}
        />
        {text && (
          <button onClick={() => void submit()} className="text-xs font-medium text-[var(--accent)] shrink-0">
            Add
          </button>
        )}
      </div>
      <QuickAddPreview text={text} now={now} />
    </div>
  )

  return (
    <div className="relative flex flex-col flex-1 min-h-0 bg-[var(--bg)]" data-testid="todo-board">
      {/* Header */}
      <div className={`flex items-center gap-3 shrink-0 border-b border-[var(--border)] ${phone ? 'px-3 py-2' : 'px-5 py-3'}`}>
        <div className="flex-1 min-w-0">
          <h1 className="text-base font-semibold">Todos</h1>
          <p className="text-xs text-[var(--icon-muted)]" data-testid="todo-summary">
            {openTodos.length} open{overdue ? ` · ${overdue} overdue` : ''}{snoozedCount ? ` · ${snoozedCount} snoozed` : ''}
          </p>
        </div>
        {loading && <Loader2 size={16} className="animate-spin text-[var(--icon-muted)]" />}
        {!phone && (
          <button onClick={onClose} title="Close (Esc)" aria-label="Close Todos" className="p-1.5 rounded-md text-[var(--icon)] hover:bg-[var(--tab-hover)]">
            <X size={18} />
          </button>
        )}
      </div>

      {/* Quick add + filters */}
      <div className={`shrink-0 flex flex-col gap-2.5 border-b border-[var(--border)] ${phone ? 'px-3 py-2' : 'px-5 py-3'}`}>
        {!phone && quickInput()}
        <div className="flex items-center gap-2 flex-wrap">
          <label className="inline-flex items-center gap-1 text-xs text-[var(--icon)]">
            Sort
            <select
              value={prefs.sort}
              data-testid="todo-sort"
              onChange={(e) => setPrefs({ sort: e.target.value as TodoSort })}
              className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-1.5 py-1 text-xs outline-none"
            >
              {(Object.keys(SORT_LABELS) as TodoSort[]).map((s) => (
                <option key={s} value={s}>{SORT_LABELS[s]}</option>
              ))}
            </select>
          </label>
          <div className="flex items-center gap-1.5 rounded-md border border-[var(--border)] px-2 flex-1 min-w-32 max-w-64 focus-within:border-[var(--accent)]">
            <Search size={13} className="text-[var(--icon-muted)] shrink-0" />
            <input
              ref={filterRef}
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && (setFilterText(''), (e.target as HTMLInputElement).blur())}
              placeholder="Filter"
              className="flex-1 min-w-0 bg-transparent py-1 text-xs"
          style={NO_RING}
            />
          </div>
          <label className="inline-flex items-center gap-1.5 text-xs text-[var(--icon)] cursor-pointer">
            <input type="checkbox" checked={prefs.showDone} onChange={(e) => setPrefs({ showDone: e.target.checked })} data-testid="todo-show-done" />
            Show done
          </label>
        </div>
        {(tagCounts.length > 0 || prefs.untagged) && (
          <div className={`flex items-center gap-1.5 ${phone ? 'overflow-x-auto -mx-3 px-3 pb-1' : 'flex-wrap'}`} data-testid="todo-tags">
            <button className={tagChip(activeTags.length === 0 && !prefs.untagged)} onClick={() => setPrefs({ tags: [], untagged: false })}>
              All
            </button>
            {tagCounts.map(({ tag, count }) => {
              const on = activeTags.includes(tag)
              return (
                <button
                  key={tag}
                  data-testid={`todo-tag-${tag}`}
                  className={tagChip(on)}
                  onClick={() => setPrefs({ tags: on ? activeTags.filter((t) => t !== tag) : [...activeTags, tag] })}
                >
                  #{tag}
                  <span className="text-[var(--icon-muted)]">{count}</span>
                </button>
              )
            })}
            <button className={tagChip(prefs.untagged)} onClick={() => setPrefs({ untagged: !prefs.untagged })}>
              Untagged
            </button>
            {activeTags.length > 1 && (
              <button
                className="shrink-0 text-xs text-[var(--accent)] px-1"
                title="How several tags combine"
                onClick={() => setPrefs({ match: prefs.match === 'any' ? 'all' : 'any' })}
                data-testid="todo-tag-match"
              >
                {prefs.match === 'any' ? 'Any of these' : 'All of these'}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Messages */}
      <Presence show={!!(error || notice || undo)}>{() => (
        <div className="anim-stack absolute left-1/2 -translate-x-1/2 bottom-20 z-40 flex flex-col gap-2 items-center w-max max-w-[90%]">
          {error && (
            <div role="alert" data-testid="todo-error" className="anim-rise flex items-center gap-3 rounded-md bg-[var(--color-danger,#ef4444)] text-white text-sm px-3 py-2 shadow-lg">
              <span>{error}</span>
              <button onClick={model.clearError} aria-label="Dismiss"><X size={14} /></button>
            </div>
          )}
          {notice && <div className="anim-rise rounded-md bg-[var(--fg)] text-[var(--bg)] text-sm px-3 py-2 shadow-lg">{notice}</div>}
          {undo && (
            <div className="anim-rise flex items-center gap-3 rounded-md bg-[var(--fg)] text-[var(--bg)] text-sm px-3 py-2 shadow-lg" data-testid="todo-undo-toast">
              <span className="truncate max-w-64">{undo.label}</span>
              <button
                className="font-semibold underline"
                data-testid="todo-undo"
                onClick={() => {
                  const u = undo
                  model.clearUndo()
                  void u.run()
                }}
              >
                Undo
              </button>
            </div>
          )}
        </div>
      )}</Presence>

      {/* Board */}
      <div data-todo-canvas="" data-testid="todo-canvas" className={`flex-1 overflow-y-auto ${phone ? 'px-3 py-3 pb-24' : 'px-5 py-4'}`}>
        {!loaded ? (
          <div className="flex justify-center py-16 text-[var(--icon-muted)]"><Loader2 size={22} className="animate-spin" /></div>
        ) : loadError ? (
          <div className="flex flex-col items-center gap-3 py-16 text-sm text-center">
            <p>Todos could not be loaded: {loadError}</p>
            <button className="rounded-md border border-[var(--border)] px-3 py-1.5 hover:bg-[var(--tab-hover)]" onClick={() => void model.load()}>Try again</button>
          </div>
        ) : todos.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-16 text-sm text-center text-[var(--icon)]" data-testid="todo-empty">
            <p className="text-base font-medium text-[var(--fg)]">No todos yet</p>
            <p>Type one above, with its date and tags inline:</p>
            <code className="text-xs bg-[var(--tab-hover)] rounded px-2 py-1">Renew passport next fri #admin !1</code>
            <code className="text-xs bg-[var(--tab-hover)] rounded px-2 py-1">Water plants every 3 days ~10m</code>
            <p className="text-xs text-[var(--icon-muted)] mt-2">They're notes in the Todos folder, so the CLI and AI agents can use them too.</p>
          </div>
        ) : (
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            {shown.length === 0 && <p className="text-sm text-[var(--icon-muted)] py-6 text-center">Nothing open matches.</p>}
            {groups
              ? groups.map((g) => (
                  <section key={g.bucket} className="mb-6" data-testid={`todo-group-${g.bucket}`}>
                    <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--icon-muted)]">
                      {BUCKET_LABELS[g.bucket]} <span className="font-normal">{g.list.length}</span>
                    </h2>
                    {grid(g.list)}
                  </section>
                ))
              : shown.length > 0 && <div className="mb-6">{grid(shown)}</div>}

            {prefs.showDone && doneList.length > 0 && (
              <section className="mt-2" data-testid="todo-done-section">
                <div className="flex items-center gap-2 mb-2">
                  <button className="inline-flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-[var(--icon-muted)]" onClick={() => setDoneOpen((v) => !v)} data-testid="todo-done-toggle">
                    <ChevronRight size={14} className={`transition-transform duration-150 ease-out ${doneOpen ? 'rotate-90' : ''}`} />
                    Done <span className="font-normal">{doneList.length}</span>
                  </button>
                  <button
                    className="ml-auto inline-flex items-center gap-1 text-xs text-[var(--icon)] hover:text-[var(--fg)]"
                    data-testid="todo-clear-completed"
                    onClick={async () => {
                      const n = await model.archiveDone()
                      if (n) setNotice(`Moved ${n} done todo${n === 1 ? '' : 's'} to Todos/Archive`)
                    }}
                  >
                    <Archive size={13} /> Clear completed
                  </button>
                </div>
                {doneOpen && grid(doneList)}
              </section>
            )}
          </DndContext>
        )}
      </div>

      {/* Phone: floating add button and a quick-add sheet */}
      {phone && !sheet && (
        <button
          onClick={() => setSheet(true)}
          aria-label="Add a todo"
          data-testid="todo-fab"
          className="absolute right-4 bottom-4 z-30 w-14 h-14 rounded-full bg-[var(--accent)] text-[var(--accent-fg,#fff)] shadow-lg flex items-center justify-center"
        >
          <Plus size={26} />
        </button>
      )}
      <Presence show={phone && sheet}>{() => (
        <>
          <div className="anim-backdrop fixed inset-0 z-[55] bg-black/40" onClick={() => setSheet(false)} />
          <div className="anim-sheet fixed inset-x-0 bottom-0 z-[56] rounded-t-xl bg-[var(--sidebar-bg)] p-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-2xl flex flex-col gap-2" role="dialog" aria-label="Add a todo">
            {quickInput(true)}
            <p className="text-[11px] text-[var(--icon-muted)]">#tag · !1 high … !3 low · today, fri 5pm, in 3 days · every week · ~30m</p>
          </div>
        </>
      )}</Presence>

    </div>
  )
}
