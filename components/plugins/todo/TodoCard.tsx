'use client'

import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { useDraggable, useDroppable } from '@dnd-kit/core'
import { AlarmClock, Check, Clock, Flag, MoonStar, Repeat, Timer } from 'lucide-react'
import { dueLabel, formatDue, isSnoozed, repeatLabel, urgencyBucket, type Todo } from '@/connected-lib/src/todo'
import { hueOf, PRIORITY_HUE, PRIORITY_LABEL } from './todoView'

interface Props {
  todo: Todo
  now: Date
  /** Draggable for the manual order (a drop is refused, with a message, in other sorts). */
  draggable: boolean
  phone: boolean
  onOpen: () => void
  onToggle: () => void
  onSnooze: () => void
}

const SWIPE = 72

/**
 * One post-it. Every card is the same size (shorter on a phone); what doesn't fit is clipped (the
 * title to three lines, two on a phone; the tags to one). The tint follows urgency (or the todo's own colour); the due chip counts down.
 * On a phone, swipe right to complete and left to snooze until tomorrow.
 */
export default function TodoCard({ todo, now, draggable, phone, onOpen, onToggle, onSnooze }: Props) {
  const done = todo.status === 'done'
  const bucket = urgencyBucket(todo, now)
  const hue = hueOf(todo.color ?? (done ? 'none' : bucket))
  const drag = useDraggable({ id: todo.path, disabled: !draggable || done })
  const drop = useDroppable({ id: todo.path, disabled: done })
  const [dx, setDx] = useState(0)
  const start = useRef<{ x: number; y: number; id: number } | null>(null)

  const setRef = (el: HTMLElement | null) => {
    drag.setNodeRef(el)
    drop.setNodeRef(el)
  }

  // Swipe (phone only). Vertical movement wins: the list must still scroll.
  const onPointerDown = (e: PointerEvent) => {
    if (!phone || e.pointerType === 'mouse') return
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
    if (e.target !== e.currentTarget) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onOpen()
    } else if (e.key.toLowerCase() === 'x') {
      e.preventDefault()
      onToggle()
    }
  }

  const style: CSSProperties = {
    '--hue': hue,
    transform: drag.transform ? `translate(${drag.transform.x}px, ${drag.transform.y}px)` : dx ? `translateX(${dx}px)` : undefined,
    transition: dx === 0 && !drag.isDragging ? 'transform 150ms ease' : undefined,
    zIndex: drag.isDragging ? 30 : undefined,
    background: 'color-mix(in srgb, var(--hue) 13%, var(--bg))',
    borderColor: drop.isOver && !drag.isDragging ? 'var(--accent)' : 'color-mix(in srgb, var(--hue) 40%, var(--border))',
  } as CSSProperties

  const visibleTags = todo.tags.slice(0, 3)
  const snoozed = isSnoozed(todo, now)

  return (
    <div className="relative" data-testid="todo-card-wrap">
      {/* What a swipe will do, revealed under the card. */}
      {phone && dx !== 0 && (
        <div className={`absolute inset-0 rounded-lg flex items-center px-4 text-white text-sm font-medium ${dx > 0 ? 'justify-start bg-[var(--color-success,#16a34a)]' : 'justify-end bg-indigo-500'}`}>
          {dx > 0 ? <><Check size={18} className="mr-1" />{done ? 'Reopen' : 'Done'}</> : <><MoonStar size={18} className="mr-1" />Tomorrow</>}
        </div>
      )}
      <div
        ref={setRef}
        {...drag.attributes}
        {...drag.listeners}
        role="button"
        tabIndex={0}
        aria-label={`${todo.title}${todo.due ? `, ${dueLabel(todo, now)}` : ''}${done ? ', done' : ''}`}
        data-testid="todo-card"
        data-todo-id={todo.id}
        data-urgency={bucket}
        onClick={onOpen}
        onKeyDown={onKeyDown}
        onPointerDown={(e) => {
          onPointerDown(e)
          drag.listeners?.onPointerDown?.(e)
        }}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        style={style}
        className={`relative flex flex-col ${phone ? 'h-36' : 'h-44'} rounded-lg border shadow-sm overflow-hidden cursor-pointer select-none outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${drag.isDragging ? 'shadow-xl opacity-90' : 'hover:shadow-md'} ${done ? 'opacity-60' : ''}`}
      >
        <div className="h-1 w-full shrink-0" style={{ background: 'var(--hue)' }} />
        <div className="flex flex-col flex-1 min-h-0 p-3 gap-2">
          <div className="flex items-start gap-2">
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
            <span className={`flex-1 min-w-0 text-sm font-medium leading-snug ${phone ? 'line-clamp-2' : 'line-clamp-3'} break-words ${done ? 'line-through' : ''}`}>{todo.title}</span>
            {todo.priority && (
              <span title={`${PRIORITY_LABEL[todo.priority]} priority`} className="shrink-0 mt-0.5" style={{ color: PRIORITY_HUE[todo.priority] }}>
                <Flag size={14} fill="currentColor" />
              </span>
            )}
          </div>

          <div className="mt-auto flex flex-col gap-1.5 text-xs">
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
      </div>
    </div>
  )
}
