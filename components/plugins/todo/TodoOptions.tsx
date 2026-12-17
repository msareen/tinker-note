'use client'

import { useMemo, useState, type ReactNode } from 'react'
import { CalendarClock, ExternalLink, Flag, Hash, MoonStar, Palette, Repeat, Timer, Trash2, X } from 'lucide-react'
import {
  TODO_COLORS,
  addDays,
  dueLabel,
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

type Panel = 'due' | 'priority' | 'tags' | 'repeat' | 'estimate' | 'color' | 'snooze' | 'delete'

interface Props {
  todo: Todo
  allTags: string[]
  now: Date
  onPatch: (patch: TodoPatch) => void
  onOpenNote: () => void
  onDelete: () => void
}

const REPEATS = ['daily', 'weekdays', 'weekly', 'monthly', 'yearly']
/** For inputs whose border shows focus already (the global :focus-visible ring would draw a second one). */
const NO_RING = { outline: 'none' } as const
const fieldCls = 'w-full min-w-0 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-xs focus:border-[var(--accent)]'
const chipCls = 'rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-xs hover:bg-[var(--tab-hover)] transition-colors'

/**
 * The options of a todo, inside its card while the card has focus: a row of buttons (each shows
 * the value it holds) and, under it, the one panel that is open. Every change is saved at once.
 */
export default function TodoOptions({ todo, allTags, now, onPatch, onOpenNote, onDelete }: Props) {
  const [panel, setPanel] = useState<Panel | null>(null)
  const done = todo.status === 'done'

  const button = (p: Panel, title: string, icon: ReactNode, label = '', set = false) => (
    <button
      type="button"
      key={p}
      title={title}
      aria-label={label ? `${title}: ${label}` : title}
      aria-expanded={panel === p}
      data-testid={p === 'delete' ? 'todo-delete' : `todo-opt-${p}`}
      onClick={() => setPanel((cur) => (cur === p ? null : p))}
      className={`inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs transition-colors ${
        panel === p
          ? 'bg-[color-mix(in_srgb,var(--hue)_32%,transparent)] text-[var(--fg)]'
          : `${set ? 'text-[var(--fg)]' : 'text-[var(--icon)]'} hover:bg-[color-mix(in_srgb,var(--hue)_20%,transparent)]`
      }`}
    >
      {icon}
      {label && <span className="max-w-[7.5rem] truncate">{label}</span>}
    </button>
  )

  return (
    <div className="flex flex-col gap-2" data-testid="todo-options">
      <div className="flex flex-wrap items-center gap-0.5 -mx-1.5" role="toolbar" aria-label="Todo options">
        {button('due', 'Due date', <CalendarClock size={14} />, todo.due ? dueLabel(todo, now) : '', !!todo.due)}
        {button(
          'priority',
          'Priority',
          <Flag size={14} fill={todo.priority ? 'currentColor' : 'none'} style={todo.priority ? { color: PRIORITY_HUE[todo.priority] } : undefined} />,
          todo.priority ? PRIORITY_LABEL[todo.priority] : '',
          !!todo.priority,
        )}
        {button('tags', 'Tags', <Hash size={14} />, todo.tags.length ? String(todo.tags.length) : '', todo.tags.length > 0)}
        {button('repeat', 'Repeat', <Repeat size={14} />, todo.repeat ? repeatLabel(todo.repeat) : '', !!todo.repeat)}
        {button('estimate', 'Time it takes', <Timer size={14} />, todo.estimate ?? '', !!todo.estimate)}
        {button('color', 'Colour', <Palette size={14} style={todo.color ? { color: hueOf(todo.color) } : undefined} />)}
        {!done && button('snooze', 'Snooze', <MoonStar size={14} />, todo.snoozed ? 'Snoozed' : '', !!todo.snoozed)}
        <span className="flex-1" />
        <button
          type="button"
          title="Open as note"
          aria-label="Open as note"
          data-testid="todo-open-note"
          onClick={onOpenNote}
          className="inline-flex items-center rounded-md px-1.5 py-1 text-[var(--icon)] hover:bg-[color-mix(in_srgb,var(--hue)_20%,transparent)]"
        >
          <ExternalLink size={14} />
        </button>
        {button('delete', 'Delete', <Trash2 size={14} className="text-[var(--color-danger,#ef4444)]" />)}
      </div>

      {panel && (
        <div
          className="flex flex-col gap-2 rounded-md border border-[color-mix(in_srgb,var(--hue)_35%,var(--border))] bg-[color-mix(in_srgb,var(--bg)_70%,transparent)] p-2"
          data-testid={`todo-panel-${panel}`}
        >
          {panel === 'due' && <DuePanel todo={todo} now={now} onPatch={onPatch} />}
          {panel === 'priority' && <PriorityPanel todo={todo} onPatch={onPatch} />}
          {panel === 'tags' && <TagsPanel todo={todo} allTags={allTags} onPatch={onPatch} />}
          {panel === 'repeat' && <RepeatPanel todo={todo} now={now} onPatch={onPatch} />}
          {panel === 'estimate' && <EstimatePanel todo={todo} onPatch={onPatch} />}
          {panel === 'color' && <ColorPanel todo={todo} onPatch={onPatch} />}
          {panel === 'snooze' && <SnoozePanel todo={todo} now={now} onPatch={onPatch} />}
          {panel === 'delete' && (
            <div className="flex items-center gap-2">
              <span className="text-xs flex-1">Move it to the recycle bin?</span>
              <button className={chipCls} onClick={() => setPanel(null)}>Cancel</button>
              <button
                data-testid="todo-delete-confirm"
                className={`${chipCls} border-[var(--color-danger,#ef4444)] text-[var(--color-danger,#ef4444)]`}
                onClick={onDelete}
              >
                Delete
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function DuePanel({ todo, now, onPatch }: { todo: Todo; now: Date; onPatch: Props['onPatch'] }) {
  const [text, setText] = useState('')
  const [error, setError] = useState(false)
  const datePart = todo.due?.slice(0, 10) ?? ''
  const timePart = todo.due && hasTime(todo.due) ? todo.due.slice(11, 16) : ''
  const today = startOfDay(now)
  const setDue = (date: string, time: string) => onPatch({ due: date ? (time ? `${date}T${time}` : date) : null })
  const apply = () => {
    if (!text.trim()) return
    const due = parseDueText(text, new Date())
    if (!due) return setError(true)
    setError(false)
    setText('')
    onPatch({ due })
  }
  return (
    <>
      {todo.due && <span className="text-[11px] text-[var(--icon-muted)]">{formatDue(todo.due, now)}</span>}
      <div className="flex gap-1.5">
        <input type="date" value={datePart} data-testid="todo-date" onChange={(e) => setDue(e.target.value, timePart)} className={fieldCls} style={NO_RING} />
        <input type="time" value={timePart} disabled={!datePart} data-testid="todo-time" onChange={(e) => setDue(datePart, e.target.value)} className={`${fieldCls} w-24 shrink-0`} style={NO_RING} />
      </div>
      <div className="flex flex-wrap gap-1">
        <button className={chipCls} onClick={() => setDue(formatDate(today), timePart)}>Today</button>
        <button className={chipCls} onClick={() => setDue(formatDate(addDays(today, 1)), timePart)}>Tomorrow</button>
        <button className={chipCls} onClick={() => setDue(formatDate(addDays(today, ((8 - today.getDay()) % 7) || 7)), timePart)}>Next week</button>
        {todo.due && <button className={chipCls} onClick={() => setDue('', '')}>No date</button>}
      </div>
      <input
        value={text}
        placeholder='or type "fri 5pm", "in 3 days"…'
        data-testid="todo-due-text"
        onChange={(e) => {
          setText(e.target.value)
          setError(false)
        }}
        onKeyDown={(e) => e.key === 'Enter' && apply()}
        onBlur={apply}
        className={`${fieldCls} ${error ? 'border-[var(--color-danger,#ef4444)]' : ''}`}
        style={NO_RING}
      />
      {error && <span className="text-[11px] text-[var(--color-danger,#ef4444)]">Not a date I understand.</span>}
    </>
  )
}

function PriorityPanel({ todo, onPatch }: { todo: Todo; onPatch: Props['onPatch'] }) {
  return (
    <div className="flex flex-wrap gap-1">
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
  )
}

function TagsPanel({ todo, allTags, onPatch }: { todo: Todo; allTags: string[]; onPatch: Props['onPatch'] }) {
  const [input, setInput] = useState('')
  const suggestions = useMemo(
    () => allTags.filter((t) => !todo.tags.includes(t) && t.startsWith(input.toLowerCase().replace(/^#/, ''))).slice(0, 8),
    [allTags, todo.tags, input],
  )
  const add = (raw: string) => {
    const t = raw.trim().toLowerCase().replace(/^#/, '')
    setInput('')
    if (t && !todo.tags.includes(t)) onPatch({ tags: [...todo.tags, t] })
  }
  return (
    <>
      {todo.tags.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {todo.tags.map((t) => (
            <span key={t} className="inline-flex items-center gap-1 rounded-md bg-[color-mix(in_srgb,var(--fg)_8%,transparent)] px-1.5 py-0.5 text-xs">
              #{t}
              <button aria-label={`Remove tag ${t}`} onClick={() => onPatch({ tags: todo.tags.filter((x) => x !== t) })} className="text-[var(--icon-muted)] hover:text-[var(--fg)]">
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
      )}
      <input
        autoFocus
        value={input}
        placeholder="Add a tag and press Enter"
        data-testid="todo-tag-input"
        onChange={(e) => setInput(e.target.value.replace(/\s/g, ''))}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault()
            add(input)
          }
        }}
        className={fieldCls}
        style={NO_RING}
      />
      {suggestions.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {suggestions.map((t) => (
            <button key={t} className={chipCls} onClick={() => add(t)}>#{t}</button>
          ))}
        </div>
      )}
    </>
  )
}

function RepeatPanel({ todo, now, onPatch }: { todo: Todo; now: Date; onPatch: Props['onPatch'] }) {
  const custom = !!todo.repeat && !REPEATS.includes(todo.repeat)
  const [customText, setCustomText] = useState(custom ? todo.repeat! : '')
  const [showCustom, setShowCustom] = useState(custom)
  const today = formatDate(startOfDay(now))
  return (
    <>
      <select
        value={showCustom ? 'custom' : (todo.repeat ?? '')}
        data-testid="todo-repeat"
        onChange={(e) => {
          const v = e.target.value
          if (v === 'custom') {
            setShowCustom(true)
            setCustomText(customText || 'every 2 weeks')
          } else {
            setShowCustom(false)
            onPatch({ repeat: v || null, ...(v && !todo.due ? { due: today } : {}) })
          }
        }}
        className={fieldCls}
        style={NO_RING}
      >
        <option value="">Doesn't repeat</option>
        {REPEATS.map((r) => (
          <option key={r} value={r}>{repeatLabel(r)}</option>
        ))}
        <option value="custom">Custom…</option>
      </select>
      {showCustom && (
        <input
          value={customText}
          placeholder="every 3 days"
          onChange={(e) => setCustomText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          onBlur={() => {
            const r = normalizeRepeat(customText)
            if (r) onPatch({ repeat: r, ...(!todo.due ? { due: today } : {}) })
          }}
          className={fieldCls}
          style={NO_RING}
        />
      )}
      {todo.repeat && <span className="text-[11px] text-[var(--icon-muted)]">Completing it moves it to the next date instead of closing it.</span>}
    </>
  )
}

function EstimatePanel({ todo, onPatch }: { todo: Todo; onPatch: Props['onPatch'] }) {
  const [value, setValue] = useState(todo.estimate ?? '')
  const save = () => {
    if (!value.trim()) return todo.estimate && onPatch({ estimate: null })
    const e = normalizeEstimate(value)
    if (e && e !== todo.estimate) onPatch({ estimate: e })
    else setValue(todo.estimate ?? '')
  }
  return (
    <input
      autoFocus
      value={value}
      placeholder="e.g. 30m, 1h30m"
      data-testid="todo-estimate"
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => e.key === 'Enter' && save()}
      onBlur={save}
      className={fieldCls}
      style={NO_RING}
    />
  )
}

function ColorPanel({ todo, onPatch }: { todo: Todo; onPatch: Props['onPatch'] }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      <button
        aria-label="Colour by urgency"
        title="By urgency"
        onClick={() => onPatch({ color: null })}
        className={`w-5 h-5 rounded-full border-2 bg-gradient-to-br from-red-400 via-amber-300 to-blue-400 ${!todo.color ? 'border-[var(--fg)]' : 'border-transparent'}`}
      />
      {TODO_COLORS.map((c) => (
        <button
          key={c}
          aria-label={c}
          title={c}
          onClick={() => onPatch({ color: c })}
          className={`w-5 h-5 rounded-full border-2 ${todo.color === c ? 'border-[var(--fg)]' : 'border-transparent'}`}
          style={{ background: hueOf(c) }}
        />
      ))}
    </div>
  )
}

function SnoozePanel({ todo, now, onPatch }: { todo: Todo; now: Date; onPatch: Props['onPatch'] }) {
  const today = startOfDay(now)
  return (
    <>
      {todo.snoozed && <span className="text-[11px] text-[var(--icon-muted)]">Hidden from the board until {todo.snoozed}.</span>}
      <div className="flex flex-wrap gap-1">
        <button className={chipCls} onClick={() => onPatch({ snoozed: formatDate(addDays(today, 1)) })}>Tomorrow</button>
        <button className={chipCls} onClick={() => onPatch({ snoozed: formatDate(addDays(today, 7)) })}>A week</button>
        {todo.snoozed && <button className={chipCls} onClick={() => onPatch({ snoozed: null })}>Wake up</button>}
      </div>
    </>
  )
}
