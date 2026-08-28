'use client'

import { ArrowUpDown } from 'lucide-react'
import { useSortStore, SORT_LABELS, SORT_SHORT_LABELS } from '@/store/sortStore'

/**
 * Sidebar header affordance for the sort picker. Always present so the menu is
 * discoverable, but it only speaks up when a sorted view is actually active:
 * then it's an accent chip naming the mode. In Manual it's a bare icon styled
 * like the folder-view toggle beside it — Manual *is* the absence of a sorted
 * view, so there is nothing to announce.
 */
export default function SortBadge({ onOpen }: { onOpen: (rect: DOMRect) => void }) {
  const sortMode = useSortStore((s) => s.mode)
  const sorted = sortMode !== 'manual'

  return (
    <button
      className={`flex items-center gap-1 rounded-md transition-colors ${
        sorted
          ? 'px-1.5 py-0.5 border border-accent/30 bg-accent/10 text-[10px] font-medium text-[var(--accent)] hover:bg-accent/20'
          : 'p-1 text-[var(--icon-muted)] hover:bg-[var(--tab-hover)] hover:text-[var(--fg)]'
      }`}
      onClick={(e) => onOpen((e.currentTarget as HTMLElement).getBoundingClientRect())}
      title={sorted ? `Sorted view: ${SORT_LABELS[sortMode]} — click to change or save` : 'Sort files'}
    >
      <ArrowUpDown size={sorted ? 10 : 13} />
      {sorted && SORT_SHORT_LABELS[sortMode]}
    </button>
  )
}
