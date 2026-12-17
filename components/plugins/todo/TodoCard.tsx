'use client'

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { useDraggable, useDroppable } from '@dnd-kit/core'
import { AlarmClock, ArrowLeft, Check, Clock, Flag, Link2, MoonStar, Plus, Repeat, Timer, X } from 'lucide-react'
import {
  bodyOverview,
  dueLabel,
  formatDue,
  isSnoozed,
  joinChecklist,
  repeatLabel,
  splitChecklist,
  stepDepth,
  urgencyBucket,
  type Subtask,
  type Todo,
  type TodoPatch,
} from '@/connected-lib/src/todo'
import { hueOf, PRIORITY_HUE, PRIORITY_LABEL } from './todoView'
import TodoOptions from './TodoOptions'

interface Props {
  todo: Todo
  now: Date
  /** Draggable for the manual order (a drop is refused, with a message, in other sorts). */
  draggable: boolean
  phone: boolean
  /** Has focus: edited in place, with its options showing. */
  expanded: boolean
  allTags: string[]
  onExpand: () => void
  onCollapse: () => void
  onToggle: () => void
  onSnooze: () => void
  onPatch: (patch: TodoPatch) => void
  onSetBody: (body: string) => void
  /** Ticks one step from the resting card (index as `bodyOverview` counts them). */
  onToggleStep: (index: number) => void
  /** A tick in the open card, with the whole new body; `finishes` when it ticks the last open step. */
  onTickSteps: (body: string, finishes: boolean) => void
  onOpenNote: () => void
  onDelete: () => void
  /** Share links, where they can be made (see `TodoOptions`). */
  sharing?: { link: string | true | undefined; onShare: () => Promise<string | null>; onUnshare: () => void }
  /** Desktop, open: its place in the grid (two columns, its own row; `openPlace` in TodoBoard). */
  gridPlace?: { gridRow: number; gridColumn: string }
}

const SWIPE = 72
/** Every card's height at rest: 308px on desktop, 252px on a phone. */
const CARD_HEIGHT = { desktop: 'h-[19.25rem]', phone: 'h-[15.75rem]' } as const
/**
 * Where an open card sits. On desktop it stays in the grid, two columns wide (`gridPlace`) and as
 * tall as its contents need, and the cards around it move out of its way (sliding there, see
 * `useSlide`). On a phone it covers the board's card area (`data-todo-canvas`: below the header
 * and filters, above the section bar) with a 12px gap all round, placed by `useCanvasRect`; its
 * slot keeps its size underneath.
 */
const OPEN_PLACEMENT = {
  desktop: 'relative min-h-[19.25rem]',
  phone: 'fixed overflow-y-auto overscroll-contain',
} as const
/** The gap between an open card and the edges of the card area on a phone. */
const CANVAS_GAP = 12

type Rect = { top: number; left: number; width: number; height: number }

/**
 * Desktop: when a card's place in its grid changes (another card opened or closed beside it), it
 * slides from where it was instead of jumping. Positions are taken relative to the grid, so
 * scrolling doesn't count as a move, and a card that changed grids (urgency groups) just appears.
 */
function useSlide(on: boolean, wrapRef: { current: HTMLElement | null }) {
  const last = useRef<{ grid: Element; x: number; y: number } | null>(null)
  useLayoutEffect(() => {
    const wrap = wrapRef.current
    const grid = wrap?.parentElement
    if (!on || !wrap || !grid) {
      last.current = null
      return
    }
    const g = grid.getBoundingClientRect()
    const r = wrap.getBoundingClientRect()
    const now = { grid, x: r.left - g.left, y: r.top - g.top }
    const before = last.current
    last.current = now
    if (!before || before.grid !== grid) return
    const dx = before.x - now.x
    const dy = before.y - now.y
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    wrap.animate?.([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 220, easing: 'cubic-bezier(0.2, 0, 0, 1)' })
  })
}

/** Where the board's card area is on screen, kept up to date while `on` (resizes, the keyboard). */
function useCanvasRect(on: boolean, rootRef: { current: HTMLElement | null }): Rect | null {
  const [rect, setRect] = useState<Rect | null>(null)
  useLayoutEffect(() => {
    if (!on) return setRect(null)
    const canvas = rootRef.current?.closest<HTMLElement>('[data-todo-canvas]')
    if (!canvas) return
    const measure = () => {
      const r = canvas.getBoundingClientRect()
      setRect((old) => (old && old.top === r.top && old.left === r.left && old.width === r.width && old.height === r.height ? old : { top: r.top, left: r.left, width: r.width, height: r.height }))
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(canvas)
    window.addEventListener('resize', measure)
    window.visualViewport?.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
      window.visualViewport?.removeEventListener('resize', measure)
    }
  }, [on, rootRef])
  return rect
}
/** For fields drawn without a frame: the card itself shows that it has focus. */
const NO_RING = { outline: 'none' } as const

/** Grows a textarea to fit its text, so the card grows instead of scrolling inside. */
function fit(el: HTMLTextAreaElement | null) {
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight}px`
}

/**
 * One post-it. Every card is the same size (shorter on a phone); what doesn't fit is clipped (the title to five lines, four on a phone). The
 * tint follows urgency (or the todo's own colour); the due chip counts down.
 *
 * Clicking a card (or Enter) gives it focus: it opens up in the grid, two columns wide, and the
 * cards around it move out of its way (on a phone it fills the card area, with a gap round it and
 * a Back button), and is edited there: the title, the details and the checklist, with the options
 * under them. Clicking elsewhere, tabbing past its last field, or Escape puts it down again; every
 * change is saved as it is made. On a phone, swipe right to complete and left to snooze.
 */
export default function TodoCard(props: Props) {
  const { todo, now, draggable, phone, expanded, onExpand, onCollapse, onToggle, onSnooze } = props
  const done = todo.status === 'done'
  const bucket = urgencyBucket(todo, now)
  const hue = hueOf(todo.color ?? (done ? 'none' : bucket))
  const drag = useDraggable({ id: todo.path, disabled: !draggable || done || expanded })
  const drop = useDroppable({ id: todo.path, disabled: done })
  // dnd-kit marks a card it can't drag aria-disabled, which would disable every field in it too.
  const { 'aria-disabled': _notDisabled, ...dragAttributes } = drag.attributes
  const [dx, setDx] = useState(0)
  const start = useRef<{ x: number; y: number; id: number } | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  useSlide(!phone && !expanded, wrapRef)
  const expandedRef = useRef(expanded)
  expandedRef.current = expanded

  const setRef = (el: HTMLDivElement | null) => {
    rootRef.current = el
    drag.setNodeRef(el)
    drop.setNodeRef(el)
  }

  // Put the card down. Moving focus to the card first makes the field being typed in save (on blur).
  const collapse = () => {
    const root = rootRef.current
    if (root && root.contains(document.activeElement) && document.activeElement !== root) root.focus({ preventScroll: true })
    onCollapse()
  }
  const collapseRef = useRef(collapse)
  collapseRef.current = collapse

  useEffect(() => {
    if (!expanded) return
    // Escape (and the phone's Back, which sends one) puts the card down, before the page sees it.
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      e.stopImmediatePropagation()
      collapseRef.current()
    }
    // A press anywhere outside the card puts it down and lets go of the focus too (collapse moves
    // focus to the card so the field being typed in saves; it shouldn't stay there, ringed).
    // Escape keeps focus on the card, so the keyboard can go on from it.
    const onDown = (e: globalThis.PointerEvent) => {
      const root = rootRef.current
      if (!root || root.contains(e.target as Node)) return
      collapseRef.current()
      root.blur()
    }
    window.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onDown, true)
    rootRef.current?.scrollIntoView({ block: 'nearest' })
    // A short lift as it opens (unless the system asks for less motion).
    if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      rootRef.current?.animate?.(
        phone
          ? [{ opacity: 0, transform: 'translateY(12px) scale(0.98)' }, { opacity: 1, transform: 'none' }]
          : [{ opacity: 0.6, transform: 'scale(0.97)' }, { opacity: 1, transform: 'none' }],
        { duration: 160, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
      )
    }
    return () => {
      window.removeEventListener('keydown', onKey, true)
      document.removeEventListener('pointerdown', onDown, true)
    }
  }, [expanded, phone])

  // Focus that leaves the card for good (Tab past the end) puts it down; switching windows doesn't.
  const onBlur = () =>
    setTimeout(() => {
      const root = rootRef.current
      if (!expandedRef.current || !root || !document.hasFocus()) return
      const active = document.activeElement
      if (active && active !== document.body && !root.contains(active)) onCollapse()
    }, 0)

  // Swipe (phone only). Vertical movement wins: the list must still scroll.
  const onPointerDown = (e: PointerEvent) => {
    if (!phone || expanded || e.pointerType === 'mouse') return
    start.current = { x: e.clientX, y: e.clientY, id: e.pointerId }
  }
  const onPointerMove = (e: PointerEvent) => {
    const s = start.current
    if (!s || s.id !== e.pointerId) return
    const x = e.clientX - s.x
    const y = e.clientY - s.y
    if (Math.abs(y) > Math.abs(x) && Math.abs(y) > 10) {
      start.current = null
      setDx(0)
      return
    }
    if (Math.abs(x) > 8) setDx(Math.max(-120, Math.min(120, x)))
  }
  const onPointerUp = () => {
    if (!start.current) return
    start.current = null
    if (dx >= SWIPE) onToggle()
    else if (dx <= -SWIPE && !done) onSnooze()
    setDx(0)
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget || expanded) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onExpand()
    } else if (e.key.toLowerCase() === 'x') {
      e.preventDefault()
      onToggle()
    }
  }

  const canvas = useCanvasRect(expanded && phone, rootRef)
  const style = {
    ...(expanded && phone && canvas
      ? { top: canvas.top + CANVAS_GAP, left: canvas.left + CANVAS_GAP, width: canvas.width - 2 * CANVAS_GAP, height: canvas.height - 2 * CANVAS_GAP }
      : {}),
    '--hue': hue,
    transform: drag.transform ? `translate(${drag.transform.x}px, ${drag.transform.y}px)` : dx ? `translateX(${dx}px)` : undefined,
    transition: dx === 0 && !drag.isDragging ? 'transform 150ms ease' : undefined,
    // An open card on a phone stays under the board's toasts (z-40), so an error still shows.
    zIndex: drag.isDragging ? 30 : expanded ? (phone ? 35 : 20) : undefined,
    background: 'color-mix(in srgb, var(--hue) 13%, var(--bg))',
    borderColor: expanded
      ? 'color-mix(in srgb, var(--hue) 70%, var(--border))'
      : drop.isOver && !drag.isDragging
        ? 'var(--accent)'
        : 'color-mix(in srgb, var(--hue) 40%, var(--border))',
    ...(expanded ? NO_RING : {}),
  } as CSSProperties

  // At rest the card fills its slot; with focus it lifts out of it (OPEN_PLACEMENT).
  const placement = expanded ? OPEN_PLACEMENT[phone ? 'phone' : 'desktop'] : 'relative h-full'

  return (
    <div
      ref={wrapRef}
      className={`relative ${phone ? CARD_HEIGHT.phone : expanded ? '' : CARD_HEIGHT.desktop}`}
      style={props.gridPlace}
      data-testid="todo-card-wrap"
    >
      {/* On a phone the open card covers the card area, which is dimmed round it; a tap there puts it down. */}
      {expanded && phone && canvas && (
        <div aria-hidden className="fixed z-[34] bg-black/40" style={canvas} data-testid="todo-card-backdrop" />
      )}
      {/* What a swipe will do, revealed under the card. */}
      {phone && dx !== 0 && (
        <div className={`absolute inset-0 rounded-lg flex items-center px-4 text-white text-sm font-medium ${dx > 0 ? 'justify-start bg-[var(--color-success,#16a34a)]' : 'justify-end bg-indigo-500'}`}>
          {dx > 0 ? <><Check size={18} className="mr-1" />{done ? 'Reopen' : 'Done'}</> : <><MoonStar size={18} className="mr-1" />Tomorrow</>}
        </div>
      )}
      <div
        ref={setRef}
        {...dragAttributes}
        {...(expanded ? {} : drag.listeners)}
        role={expanded ? 'group' : 'button'}
        tabIndex={0}
        aria-label={`${todo.title}${todo.due ? `, ${dueLabel(todo, now)}` : ''}${done ? ', done' : ''}`}
        aria-roledescription={expanded ? 'todo being edited' : dragAttributes['aria-roledescription']}
        data-testid="todo-card"
        data-todo-id={todo.id}
        data-urgency={bucket}
        data-expanded={expanded ? 'true' : undefined}
        data-back-closes={expanded ? '' : undefined}
        onClick={expanded ? undefined : onExpand}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
        onPointerDown={(e) => {
          onPointerDown(e)
          if (!expanded) drag.listeners?.onPointerDown?.(e)
        }}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        style={style}
        className={`${placement} flex flex-col rounded-lg border ${expanded && phone ? '' : 'overflow-hidden'} outline-none ${
          expanded
            ? 'shadow-2xl'
            : `shadow-sm cursor-pointer select-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${drag.isDragging ? 'shadow-xl opacity-90' : 'hover:shadow-md'}`
        } ${done && !expanded ? 'opacity-60' : ''}`}
      >
        <div className="h-1 w-full shrink-0" style={{ background: 'var(--hue)' }} />
        {expanded && phone && (
          <button
            type="button"
            onClick={() => {
              collapse()
              rootRef.current?.blur()
            }}
            data-testid="todo-card-back"
            className="self-start flex items-center gap-1 ml-1.5 mt-1.5 -mb-1 px-1.5 py-1 rounded-md text-sm text-[var(--icon)] hover:text-[var(--fg)]"
          >
            <ArrowLeft size={18} />
            Back
          </button>
        )}
        {expanded ? <CardEditor {...props} /> : <CardFace todo={todo} now={now} phone={phone} shared={!!props.sharing?.link} onToggle={onToggle} onToggleStep={props.onToggleStep} />}
      </div>
    </div>
  )
}

function ToggleButton({ done, onToggle }: { done: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-label={done ? 'Mark as not done' : 'Mark as done'}
      data-testid="todo-toggle"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation()
        onToggle()
      }}
      className={`mt-0.5 shrink-0 w-[18px] h-[18px] rounded-full border-2 flex items-center justify-center transition-colors ${done ? 'bg-[var(--hue)] border-[var(--hue)] text-white' : 'border-[color-mix(in_srgb,var(--hue)_70%,var(--fg))] hover:bg-[color-mix(in_srgb,var(--hue)_25%,transparent)]'}`}
    >
      {done && <Check size={12} strokeWidth={3} />}
    </button>
  )
}

/** The card at rest: what it says, clipped to the card. */
function CardFace({
  todo,
  now,
  phone,
  shared,
  onToggle,
  onToggleStep,
}: {
  todo: Todo
  now: Date
  phone: boolean
  shared: boolean
  onToggle: () => void
  onToggleStep: (index: number) => void
}) {
  const done = todo.status === 'done'
  const overview = useMemo(() => bodyOverview(todo.body), [todo.body])
  const bucket = urgencyBucket(todo, now)
  const visibleTags = todo.tags.slice(0, 3)
  const snoozed = isSnoozed(todo, now)
  return (
    <div className="flex flex-col flex-1 min-h-0 p-3 gap-2">
      <div className="flex items-start gap-2">
        <ToggleButton done={done} onToggle={onToggle} />
        <span className={`flex-1 min-w-0 text-sm font-medium leading-snug ${phone ? 'line-clamp-3' : 'line-clamp-4'} break-words ${done ? 'line-through' : ''}`}>{todo.title}</span>
        {shared && (
          <span title="Shared via link" aria-label="Shared via link" className="shrink-0 mt-0.5 text-[var(--accent)]" data-testid="todo-shared">
            <Link2 size={14} />
          </span>
        )}
        {todo.priority && (
          <span title={`${PRIORITY_LABEL[todo.priority]} priority`} className="shrink-0 mt-0.5" style={{ color: PRIORITY_HUE[todo.priority] }}>
            <Flag size={14} fill="currentColor" />
          </span>
        )}
      </div>

      {(overview.text || overview.steps.length > 0) && (
        // What's inside, readable without opening the card; it fades out where the card ends.
        <div
          className="flex-1 min-h-0 overflow-hidden pl-[26px] flex flex-col gap-1 text-xs"
          style={{ maskImage: 'linear-gradient(to bottom, #000 calc(100% - 1.25rem), transparent)' }}
          data-testid="todo-preview"
        >
          {overview.text && <p className="whitespace-pre-line break-words line-clamp-3 text-[var(--fg)] opacity-80 shrink-0">{overview.text}</p>}
          {overview.steps.length > 0 && (
            <ul className="flex flex-col gap-0.5">
              {openFirst(overview.steps).map(({ step: s, index: i, divider }) => (
                <li
                  key={i}
                  className={`flex items-start gap-1.5 ${divider ? DIVIDER : ''}`}
                  style={stepIndent(s)}
                  data-testid="todo-face-step"
                  data-done={s.done || undefined}
                >
                  <input
                    type="checkbox"
                    checked={s.done}
                    aria-label={s.done ? `Mark "${s.text}" not done` : `Mark "${s.text}" done`}
                    data-testid="todo-face-step-check"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => e.stopPropagation()}
                    onChange={() => onToggleStep(i)}
                    className="shrink-0 mt-[3px]"
                    style={{ accentColor: 'var(--hue)' }}
                  />
                  <span className={`min-w-0 break-words leading-snug ${s.done ? DONE_TEXT : ''}`}>{s.text}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="mt-auto flex flex-col gap-1.5 text-xs shrink-0">
        {todo.due && !done && (
          <span
            title={formatDue(todo.due, now)}
            className="self-start inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium"
            style={{ background: 'color-mix(in srgb, var(--hue) 22%, transparent)', color: bucket === 'overdue' ? hueOf('overdue') : 'var(--fg)' }}
            data-testid="todo-due"
          >
            {bucket === 'overdue' ? <AlarmClock size={12} /> : <Clock size={12} />}
            {dueLabel(todo, now)}
          </span>
        )}
        {snoozed && (
          <span className="self-start inline-flex items-center gap-1 text-[var(--icon-muted)]">
            <MoonStar size={12} /> until {todo.snoozed}
          </span>
        )}
        {(todo.repeat || todo.estimate || todo.subtasks.total > 0) && (
          <div className="flex items-center gap-2.5 text-[var(--icon)]">
            {todo.repeat && (
              <span title={repeatLabel(todo.repeat)} className="inline-flex items-center gap-0.5">
                <Repeat size={12} />
              </span>
            )}
            {todo.estimate && (
              <span title="Estimate" className="inline-flex items-center gap-0.5">
                <Timer size={12} />
                {todo.estimate}
              </span>
            )}
            {todo.subtasks.total > 0 && (
              <span title={`${todo.subtasks.done} of ${todo.subtasks.total} subtasks done`} className="inline-flex items-center gap-1 flex-1 min-w-0">
                <span className="h-1.5 flex-1 max-w-16 rounded-full bg-[color-mix(in_srgb,var(--fg)_12%,transparent)] overflow-hidden">
                  <span className="block h-full rounded-full" style={{ width: `${(100 * todo.subtasks.done) / todo.subtasks.total}%`, background: 'var(--hue)' }} />
                </span>
                {todo.subtasks.done}/{todo.subtasks.total}
              </span>
            )}
          </div>
        )}
        {visibleTags.length > 0 && (
          <div className="flex items-center gap-1 overflow-hidden whitespace-nowrap">
            {visibleTags.map((t) => (
              <span key={t} className="rounded px-1.5 py-px bg-[color-mix(in_srgb,var(--fg)_8%,transparent)] text-[var(--icon)] truncate max-w-24">
                #{t}
              </span>
            ))}
            {todo.tags.length > visibleTags.length && <span className="text-[var(--icon-muted)]">+{todo.tags.length - visibleTags.length}</span>}
          </div>
        )}
      </div>
    </div>
  )
}

/** A sub-step sits in by its depth. */
const stepIndent = (s: Subtask): CSSProperties | undefined => (stepDepth(s) ? { paddingLeft: `${stepDepth(s) * 14}px` } : undefined)

/** A done step: struck through, in the dimmer secondary colour. */
const DONE_TEXT = 'line-through text-[var(--icon-muted)]'
/** The line between the open steps and the done ones below them. */
const DIVIDER = 'mt-1 pt-1 border-t border-[color-mix(in_srgb,var(--fg)_14%,transparent)]'

/**
 * Steps as a card lists them: the open ones first, then the done ones below a divider (`divider` on
 * the first done one when there are open ones above it). Each keeps its index in the note, which
 * keeps its own order. A list with sub-steps keeps the note's order.
 */
function openFirst(steps: Subtask[]): { step: Subtask; index: number; divider: boolean }[] {
  const all = steps.map((step, index) => ({ step, index, divider: false }))
  // With sub-steps, a done one moved below the divider would lose its parent: keep the note's order.
  if (steps.some((x) => stepDepth(x) > 0)) return all
  const open = all.filter((x) => !x.step.done)
  const done = all.filter((x) => x.step.done)
  if (open.length > 0 && done.length > 0) done[0] = { ...done[0], divider: true }
  return [...open, ...done]
}

/** The body as the board edits it: details and a checklist, or (when the two are mixed) the markdown itself. */
function bodyParts(body: string): { raw: string | null; details: string; steps: Subtask[] } {
  const parts = splitChecklist(body)
  return parts ? { raw: null, details: parts.details, steps: parts.steps } : { raw: body.trim(), details: '', steps: [] }
}

/** The card with focus: everything edited in place. */
function CardEditor({ todo, now, allTags, onToggle, onPatch, onSetBody, onTickSteps, onOpenNote, onDelete, sharing }: Props) {
  const done = todo.status === 'done'
  const [title, setTitle] = useState(todo.title)
  const [initial] = useState(() => bodyParts(todo.body))
  const [raw, setRaw] = useState<string | null>(initial.raw)
  const [details, setDetails] = useState(initial.details)
  const [steps, setSteps] = useState<Subtask[]>(initial.steps)
  const [newStep, setNewStep] = useState('')
  const [focusStep, setFocusStep] = useState<number | null>(null)
  const titleRef = useRef<HTMLTextAreaElement>(null)
  const detailsRef = useRef<HTMLTextAreaElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const stepRefs = useRef<(HTMLInputElement | null)[]>([])
  const addStepRef = useRef<HTMLInputElement>(null)

  // Focus lands in the title, at its end.
  useEffect(() => {
    const el = titleRef.current
    if (!el) return
    el.focus({ preventScroll: true })
    el.setSelectionRange(el.value.length, el.value.length)
  }, [])
  useLayoutEffect(() => fit(titleRef.current), [title])
  useLayoutEffect(() => fit(detailsRef.current), [details, raw])

  // Another device (or the CLI, or the editor) changed it: follow, unless that field is being typed in.
  useEffect(() => {
    if (document.activeElement !== titleRef.current) setTitle(todo.title)
  }, [todo.title])
  useEffect(() => {
    if (bodyRef.current?.contains(document.activeElement)) return
    const next = bodyParts(todo.body)
    setRaw(next.raw)
    setDetails(next.details)
    setSteps(next.steps)
  }, [todo.body])

  useEffect(() => {
    if (focusStep === null) return
    stepRefs.current[focusStep]?.focus()
    setFocusStep(null)
  }, [focusStep, steps.length])

  const saveTitle = () => {
    const t = title.replace(/\s+/g, ' ').trim()
    if (!t) setTitle(todo.title)
    else if (t !== todo.title) onPatch({ title: t })
  }
  const current = () => {
    const parts = bodyParts(todo.body)
    return parts.raw ?? joinChecklist(parts.details, parts.steps)
  }
  /** Set once a tick completed the todo: the card is going away, and nothing it still holds may be written over that. */
  const finished = useRef(false)
  const saveBody = (d: string, s: Subtask[]) => {
    if (finished.current) return
    const body = joinChecklist(d, s.filter((x) => x.text.trim()))
    if (body !== current()) onSetBody(body)
  }
  const saveRaw = () => {
    if (raw !== null && raw.trim() !== current()) onSetBody(raw)
  }
  const removeStep = (i: number, focusAfter: boolean) => {
    const next = steps.filter((_, j) => j !== i)
    setSteps(next)
    saveBody(details, next)
    if (focusAfter) setFocusStep(Math.max(0, i - 1))
  }

  const field = 'w-full bg-transparent resize-none placeholder:text-[var(--icon-muted)]'

  return (
    <div className="flex flex-col flex-1 gap-2.5 p-3" data-testid="todo-editor">
      <div className="flex items-start gap-2">
        <ToggleButton done={done} onToggle={onToggle} />
        <textarea
          ref={titleRef}
          value={title}
          rows={1}
          aria-label="Title"
          data-testid="todo-title-input"
          onChange={(e) => setTitle(e.target.value)}
          onBlur={saveTitle}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              saveTitle()
              ;(detailsRef.current ?? stepRefs.current[0])?.focus()
            }
          }}
          className={`${field} flex-1 min-w-0 text-sm font-medium leading-snug break-words ${done ? 'line-through' : ''}`}
          style={NO_RING}
        />
      </div>

      <div ref={bodyRef} className="flex flex-col gap-1.5 pl-[26px]">
        {raw !== null ? (
          <>
            <textarea
              ref={detailsRef}
              value={raw}
              rows={3}
              aria-label="Notes"
              data-testid="todo-body-raw"
              onChange={(e) => setRaw(e.target.value)}
              onBlur={saveRaw}
              className={`${field} text-xs leading-relaxed font-mono`}
              style={NO_RING}
            />
            <span className="text-[11px] text-[var(--icon-muted)]">Steps and text are mixed in this note, so it is edited as markdown.</span>
          </>
        ) : (
          <>
            <textarea
              ref={detailsRef}
              value={details}
              rows={1}
              placeholder="Add details"
              aria-label="Details"
              data-testid="todo-details"
              onChange={(e) => setDetails(e.target.value)}
              onBlur={() => saveBody(details, steps)}
              onKeyDown={(e) => {
                // Enter goes to the next row (the first step, or "Add a step"); Shift+Enter starts a new line.
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  const first = openFirst(steps)[0]
                  ;((first && stepRefs.current[first.index]) || addStepRef.current)?.focus()
                }
              }}
              className={`${field} text-xs leading-relaxed text-[var(--fg)]`}
              style={NO_RING}
            />
            {steps.length > 0 && (
              <ul className="flex flex-col gap-0.5" data-testid="todo-steps">
                {openFirst(steps).map(({ step: s, index: i, divider }) => (
                  <li
                    key={i}
                    className={`group flex items-center gap-1.5 ${divider ? DIVIDER : ''}`}
                    style={stepIndent(s)}
                    data-testid="todo-step"
                    data-done={s.done || undefined}
                  >
                    <input
                      type="checkbox"
                      checked={s.done}
                      aria-label={s.done ? `Mark "${s.text}" not done` : `Mark "${s.text}" done`}
                      data-testid="todo-step-check"
                      onChange={() => {
                        const next = steps.map((x, j) => (j === i ? { ...x, done: !x.done } : x))
                        const kept = next.filter((x) => x.text.trim())
                        // The last open step ticked: the todo is done too (the board puts the card down).
                        const finishes = !s.done && !done && kept.length > 0 && kept.every((x) => x.done)
                        setSteps(next)
                        if (finished.current) return
                        if (finishes) finished.current = true
                        onTickSteps(joinChecklist(details, kept), finishes)
                      }}
                      className="shrink-0"
                      style={{ accentColor: 'var(--hue)' }}
                    />
                    <input
                      ref={(el) => {
                        stepRefs.current[i] = el
                      }}
                      value={s.text}
                      aria-label="Step"
                      data-testid="todo-step-text"
                      onChange={(e) => setSteps((list) => list.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))}
                      onBlur={() => saveBody(details, steps)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          // A sibling: same indent and bullet as the step Enter was pressed in.
                          setSteps([...steps.slice(0, i + 1), { done: false, text: '', ...(s.marker ? { marker: s.marker } : {}) }, ...steps.slice(i + 1)])
                          setFocusStep(i + 1)
                        } else if (e.key === 'Backspace' && !s.text) {
                          e.preventDefault()
                          removeStep(i, true)
                        }
                      }}
                      className={`flex-1 min-w-0 bg-transparent text-xs ${s.done ? DONE_TEXT : ''}`}
                      style={NO_RING}
                    />
                    <button
                      type="button"
                      aria-label="Remove step"
                      onClick={() => removeStep(i, false)}
                      className="shrink-0 opacity-0 group-hover:opacity-100 focus:opacity-100 text-[var(--icon-muted)] hover:text-[var(--fg)]"
                    >
                      <X size={12} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex items-center gap-1.5 text-[var(--icon-muted)]">
              <Plus size={13} className="shrink-0" />
              <input
                ref={addStepRef}
                value={newStep}
                placeholder="Add a step"
                aria-label="Add a step"
                data-testid="todo-step-add"
                onChange={(e) => setNewStep(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newStep.trim()) {
                    e.preventDefault()
                    const next = [...steps, { done: false, text: newStep.trim() }]
                    setSteps(next)
                    setNewStep('')
                    saveBody(details, next)
                  }
                }}
                className="flex-1 min-w-0 bg-transparent text-xs text-[var(--fg)] placeholder:text-[var(--icon-muted)]"
                style={NO_RING}
              />
            </div>
          </>
        )}
      </div>

      {/* The options sit at the bottom of the card, however short the text above them is. */}
      <div className="mt-auto pt-1" data-testid="todo-options-dock">
        <TodoOptions todo={todo} allTags={allTags} now={now} onPatch={onPatch} onOpenNote={onOpenNote} onDelete={onDelete} sharing={sharing} />
      </div>
    </div>
  )
}
