'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ExternalLink, MoonStar, Trash2, X } from 'lucide-react'
import {
  TODO_COLORS,
  addDays,
  formatDate,
  formatDue,
  hasTime,
  normalizeEstimate,
  normalizeRepeat,
  parseDueText,
  repeatLabel,
  startOfDay,
  type Todo,
  type TodoPatch,
  type TodoPriority,
} from '@/connected-lib/src/todo'
import { hueOf, PRIORITY_HUE, PRIORITY_LABEL } from './todoView'

interface Props {
  todo: Todo
  allTags: string[]
  now: Date
  phone: boolean
  onPatch: (patch: TodoPatch) => void
  onToggle: () => void
  onOpenNote: () => void
  onDelete: () => void
  onClose: () => void
}

const REPEATS = ['daily', 'weekdays', 'weekly', 'monthly', 'yearly']

const fieldCls =
  'w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-sm outline-none focus:border-[var(--accent)]'
const chipCls = 'rounded-md border border-[var(--border)] px-2 py-1 text-xs hover:bg-[var(--tab-hover)] transition-colors'
const labelCls = 'text-[11px] font-semibold uppercase tracking-wide text-[var(--icon-muted)]'

/**
 * Edits one todo's fields. Each change is saved at once (text fields on Enter or when they lose
 * focus). The note body and subtasks are edited in the full editor: "Open as note".
 */
export default function TodoDetail({ todo, allTags, now, phone, onPatch, onToggle, onOpenNote, onDelete, onClose }: Props) {
  const [title, setTitle] = useState(todo.title)
  const [dueText, setDueText] = useState('')
  const [dueError, setDueError] = useState(false)
  const [tagInput, setTagInput] = useState('')
  const [customRepeat, setCustomRepeat] = useState(todo.repeat && !REPEATS.includes(todo.repeat) ? todo.repeat : '')
  const [estimate, setEstimate] = useState(todo.estimate ?? '')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const titleRef = useRef<HTMLTextAreaElement>(null)

  // Another device (or the CLI) may change the todo while it's open.
  useEffect(() => setTitle(todo.title), [todo.title])
  useEffect(() => setEstimate(todo.estimate ?? ''), [todo.estimate])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const done = todo.status === 'done'
  const datePart = todo.due?.slice(0, 10) ?? ''
  const timePart = todo.due && hasTime(todo.due) ? todo.due.slice(11, 16) : ''
  const suggestions = useMemo(() => allTags.filter((t) => !todo.tags.includes(t) && t.startsWith(tagInput.toLowerCase().replace(/^#/, ''))).slice(0, 8), [allTags, todo.tags, tagInput])

  const saveTitle = () => {
    const t = title.replace(/\s+/g, ' ').trim()
    if (!t) setTitle(todo.title)
    else if (t !== todo.title) onPatch({ title: t })
  }
  const setDue = (date: string, time: string) => onPatch({ due: date ? (time ? `${date}T${time}` : date) : null })
  const applyDueText = () => {
    if (!dueText.trim()) return
    const due = parseDueText(dueText, new Date())
    if (!due) return setDueError(true)
    setDueError(false)
    setDueText('')
    onPatch({ due })
  }
  const addTag = (raw: string) => {
    const t = raw.trim().toLowerCase().replace(/^#/, '')
    setTagInput('')
    if (t && !todo.tags.includes(t)) onPatch({ tags: [...todo.tags, t] })
  }
  const today = startOfDay(now)

  return (
    <div
      role="dialog"
      aria-label="Todo details"
      data-testid="todo-detail"
      className={
        phone
          ? 'fixed inset-0 z-[60] flex flex-col bg-[var(--sidebar-bg)]'
          : 'absolute top-0 right-0 bottom-0 z-30 w-[22rem] max-w-full flex flex-col border-l border-[var(--border)] bg-[var(--sidebar-bg)] shadow-xl'
      }
    >
      <div className="flex items-center gap-2 px-3 h-12 border-b border-[var(--border)] shrink-0">
        <button onClick={onClose} className="p-1.5 rounded-md text-[var(--icon)] hover:bg-[var(--tab-hover)]" aria-label="Close">
          {phone ? <ArrowLeft size={18} /> : <X size={18} />}
        </button>
        <span className="flex-1 text-sm font-semibold">Todo</span>
        <button onClick={onToggle} data-testid="todo-detail-toggle" className={`${chipCls} ${done ? '' : 'border-[var(--accent)] text-[var(--accent)]'}`}>
          {done ? 'Reopen' : todo.repeat ? 'Done (next)' : 'Mark done'}
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-5">
        <textarea
          ref={titleRef}
          value={title}
          rows={2}
          data-testid="todo-detail-title"
          onChange={(e) => setTitle(e.target.value)}
          onBlur={saveTitle}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              titleRef.current?.blur()
            }
          }}
          className={`${fieldCls} text-base font-medium resize-none ${done ? 'line-through' : ''}`}
        />

        <section className="flex flex-col gap-2">
          <span className={labelCls}>Due{todo.due ? ` · ${formatDue(todo.due, now)}` : ''}</span>
          <div className="flex gap-2">
            <input type="date" value={datePart} data-testid="todo-detail-date" onChange={(e) => setDue(e.target.value, timePart)} className={fieldCls} />
            <input type="time" value={timePart} disabled={!datePart} data-testid="todo-detail-time" onChange={(e) => setDue(datePart, e.target.value)} className={`${fieldCls} w-32`} />
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button className={chipCls} onClick={() => setDue(formatDate(today), timePart)}>Today</button>
            <button className={chipCls} onClick={() => setDue(formatDate(addDays(today, 1)), timePart)}>Tomorrow</button>
            <button className={chipCls} onClick={() => setDue(formatDate(addDays(today, ((8 - today.getDay()) % 7) || 7)), timePart)}>Next week</button>
            {todo.due && <button className={chipCls} onClick={() => setDue('', '')}>No date</button>}
          </div>
          <input
            value={dueText}
            placeholder='or type "fri 5pm", "in 3 days"…'
            onChange={(e) => {
              setDueText(e.target.value)
              setDueError(false)
            }}
            onKeyDown={(e) => e.key === 'Enter' && applyDueText()}
            onBlur={applyDueText}
            className={`${fieldCls} ${dueError ? 'border-[var(--color-danger,#ef4444)]' : ''}`}
          />
          {dueError && <span className="text-xs text-[var(--color-danger,#ef4444)]">Not a date I understand.</span>}
        </section>

        <section className="flex flex-col gap-2">
          <span className={labelCls}>Priority</span>
          <div className="flex gap-1.5">
            <button className={`${chipCls} ${!todo.priority ? 'bg-[var(--tab-hover)]' : ''}`} onClick={() => onPatch({ priority: null })}>None</button>
            {([1, 2, 3] as TodoPriority[]).map((p) => (
              <button
                key={p}
                data-testid={`todo-priority-${p}`}
                className={`${chipCls} ${todo.priority === p ? 'bg-[var(--tab-hover)]' : ''}`}
                style={{ color: PRIORITY_HUE[p], borderColor: todo.priority === p ? PRIORITY_HUE[p] : undefined }}
                onClick={() => onPatch({ priority: p })}
              >
                {PRIORITY_LABEL[p]}
              </button>
            ))}
          </div>
        </section>

        <section className="flex flex-col gap-2">
          <span className={labelCls}>Tags</span>
          <div className="flex flex-wrap gap-1.5">
            {todo.tags.map((t) => (
              <span key={t} className="inline-flex items-center gap-1 rounded-md bg-[color-mix(in_srgb,var(--fg)_8%,transparent)] px-2 py-1 text-xs">
                #{t}
                <button aria-label={`Remove tag ${t}`} onClick={() => onPatch({ tags: todo.tags.filter((x) => x !== t) })} className="text-[var(--icon-muted)] hover:text-[var(--fg)]">
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
          <input
            value={tagInput}
            placeholder="Add a tag and press Enter"
            data-testid="todo-detail-tag"
            onChange={(e) => setTagInput(e.target.value.replace(/\s/g, ''))}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault()
                addTag(tagInput)
              }
            }}
            className={fieldCls}
          />
          {tagInput && suggestions.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {suggestions.map((t) => (
                <button key={t} className={chipCls} onClick={() => addTag(t)}>#{t}</button>
              ))}
            </div>
          )}
        </section>

        <section className="flex flex-col gap-2">
          <span className={labelCls}>Repeat{todo.repeat ? ` · ${repeatLabel(todo.repeat)}` : ''}</span>
          <select
            value={todo.repeat && REPEATS.includes(todo.repeat) ? todo.repeat : todo.repeat ? 'custom' : ''}
            data-testid="todo-detail-repeat"
            onChange={(e) => {
              const v = e.target.value
              if (v === 'custom') setCustomRepeat(customRepeat || 'every 2 weeks')
              else onPatch({ repeat: v || null, ...(v && !todo.due ? { due: formatDate(today) } : {}) })
            }}
            className={fieldCls}
          >
            <option value="">Doesn't repeat</option>
            {REPEATS.map((r) => (
              <option key={r} value={r}>{repeatLabel(r)}</option>
            ))}
            <option value="custom">Custom…</option>
          </select>
          {(customRepeat || (todo.repeat && !REPEATS.includes(todo.repeat))) && (
            <input
              value={customRepeat}
              placeholder="every 3 days"
              onChange={(e) => setCustomRepeat(e.target.value)}
              onBlur={() => {
                const r = normalizeRepeat(customRepeat)
                if (r) onPatch({ repeat: r, ...(!todo.due ? { due: formatDate(today) } : {}) })
              }}
              className={fieldCls}
            />
          )}
          {todo.repeat && <span className="text-xs text-[var(--icon-muted)]">Completing it moves it to the next date instead of closing it.</span>}
        </section>

        <section className="flex flex-col gap-2">
          <span className={labelCls}>Time it takes</span>
          <input
            value={estimate}
            placeholder="e.g. 30m, 1h30m"
            onChange={(e) => setEstimate(e.target.value)}
            onBlur={() => {
              if (!estimate.trim()) return todo.estimate && onPatch({ estimate: null })
              const e = normalizeEstimate(estimate)
              if (e && e !== todo.estimate) onPatch({ estimate: e })
              else setEstimate(todo.estimate ?? '')
            }}
            className={fieldCls}
          />
        </section>

        <section className="flex flex-col gap-2">
          <span className={labelCls}>Colour</span>
          <div className="flex gap-2">
            <button
              aria-label="Colour by urgency"
              title="By urgency"
              onClick={() => onPatch({ color: null })}
              className={`w-6 h-6 rounded-full border-2 bg-gradient-to-br from-red-400 via-amber-300 to-blue-400 ${!todo.color ? 'border-[var(--fg)]' : 'border-transparent'}`}
            />
            {TODO_COLORS.map((c) => (
              <button
                key={c}
                aria-label={c}
                title={c}
                onClick={() => onPatch({ color: c })}
                className={`w-6 h-6 rounded-full border-2 ${todo.color === c ? 'border-[var(--fg)]' : 'border-transparent'}`}
                style={{ background: hueOf(c) }}
              />
            ))}
          </div>
        </section>

        {!done && (
          <section className="flex flex-col gap-2">
            <span className={labelCls}>Snooze{todo.snoozed ? ` · until ${todo.snoozed}` : ''}</span>
            <div className="flex flex-wrap gap-1.5">
              <button className={chipCls} onClick={() => onPatch({ snoozed: formatDate(addDays(today, 1)) })}><MoonStar size={12} className="inline mr-1" />Tomorrow</button>
              <button className={chipCls} onClick={() => onPatch({ snoozed: formatDate(addDays(today, 7)) })}>A week</button>
              {todo.snoozed && <button className={chipCls} onClick={() => onPatch({ snoozed: null })}>Wake up</button>}
            </div>
          </section>
        )}

        <section className="flex flex-col gap-2">
          <span className={labelCls}>Notes{todo.subtasks.total ? ` · ${todo.subtasks.done}/${todo.subtasks.total} subtasks` : ''}</span>
          {todo.body.trim() ? (
            <p className="text-sm text-[var(--icon)] whitespace-pre-wrap line-clamp-6">{todo.body.trim()}</p>
          ) : (
            <p className="text-xs text-[var(--icon-muted)]">Add details and "- [ ] step" subtasks in the note.</p>
          )}
          <button onClick={onOpenNote} data-testid="todo-open-note" className={`${chipCls} self-start inline-flex items-center gap-1.5`}>
            <ExternalLink size={12} /> Open as note
          </button>
        </section>
      </div>

      <div className="px-4 py-3 border-t border-[var(--border)] shrink-0 flex items-center gap-2">
        {confirmDelete ? (
          <>
            <span className="text-xs flex-1">Move it to the recycle bin?</span>
            <button className={chipCls} onClick={() => setConfirmDelete(false)}>Cancel</button>
            <button data-testid="todo-delete-confirm" className={`${chipCls} border-[var(--color-danger,#ef4444)] text-[var(--color-danger,#ef4444)]`} onClick={onDelete}>Delete</button>
          </>
        ) : (
          <button data-testid="todo-delete" onClick={() => setConfirmDelete(true)} className={`${chipCls} inline-flex items-center gap-1.5 text-[var(--color-danger,#ef4444)]`}>
            <Trash2 size={12} /> Delete
          </button>
        )}
      </div>
    </div>
  )
}
