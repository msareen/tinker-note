import { useEffect, useState } from 'react'
import { TODO_FOLDER, TODO_SORTS, type TodoColor, type TodoSort, type UrgencyBucket } from '@/connected-lib/src/todo'
import type { PluginEnvironment } from '@/lib/plugins/types'

/** How the board is sorted and filtered on this device (like the file tree's sort view, never synced). */
export interface TodoViewPrefs {
  sort: TodoSort
  tags: string[]
  match: 'any' | 'all'
  untagged: boolean
  showDone: boolean
}

const KEY = 'todo-view'
const DEFAULTS: TodoViewPrefs = { sort: 'urgency', tags: [], match: 'any', untagged: false, showDone: false }

export function readViewPrefs(): TodoViewPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<TodoViewPrefs> | null
    if (!raw || typeof raw !== 'object') return DEFAULTS
    return {
      sort: TODO_SORTS.includes(raw.sort as TodoSort) ? (raw.sort as TodoSort) : DEFAULTS.sort,
      tags: Array.isArray(raw.tags) ? raw.tags.filter((t): t is string => typeof t === 'string') : [],
      match: raw.match === 'all' ? 'all' : 'any',
      untagged: raw.untagged === true,
      showDone: raw.showDone === true,
    }
  } catch {
    return DEFAULTS
  }
}

export function writeViewPrefs(prefs: TodoViewPrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs))
  } catch {
    /* storage blocked: the choice lasts for this session */
  }
}

/**
 * Where the plugin keeps its notes: `Todos/` (and `Todos/Archive/`) at the vault's root, or inside
 * the home folder where every path must start with a folder (a desktop workspace of several).
 */
export function todoFolders(env: Pick<PluginEnvironment, 'homeFolder'> | undefined): { folder: string; archive: string } {
  const folder = env?.homeFolder ? `${env.homeFolder}/${TODO_FOLDER}` : TODO_FOLDER
  return { folder, archive: `${folder}/Archive` }
}

/** True on a phone-size screen (the layout the mobile shell uses below 1024px). */
export function useIsPhone(): boolean {
  const query = '(max-width: 1023px)'
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia?.(query).matches)
  useEffect(() => {
    const mq = window.matchMedia?.(query)
    if (!mq) return
    const on = () => setPhone(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  return phone
}

/** Accent colour of a card: its own colour if set, else its urgency. */
const HUES: Record<TodoColor | UrgencyBucket, string> = {
  overdue: '#ef4444',
  today: '#f59e0b',
  tomorrow: '#eab308',
  week: '#84cc16',
  later: '#3b82f6',
  none: '#94a3b8',
  yellow: '#eab308',
  green: '#22c55e',
  blue: '#3b82f6',
  pink: '#ec4899',
  purple: '#a855f7',
  orange: '#f97316',
  gray: '#6b7280',
}

export const hueOf = (key: TodoColor | UrgencyBucket): string => HUES[key]

export const PRIORITY_LABEL: Record<1 | 2 | 3, string> = { 1: 'High', 2: 'Medium', 3: 'Low' }
export const PRIORITY_HUE: Record<1 | 2 | 3, string> = { 1: '#ef4444', 2: '#f59e0b', 3: '#3b82f6' }

/**
 * Where an open card goes in a desktop grid of `cols` columns, from its place in the list: its own
 * row, and two columns, its own and the next (or the one before, in the last column), so the
 * card it takes the place of moves on and the rows below move down; nothing is covered. With one
 * column it just grows taller.
 */
export function openPlace(index: number, cols: number): { gridRow: number; gridColumn: string } | undefined {
  if (cols < 2) return undefined
  const row = Math.floor(index / cols) + 1
  const col = (index % cols) + 1
  return { gridRow: row, gridColumn: `${col < cols ? col : col - 1} / span 2` }
}
