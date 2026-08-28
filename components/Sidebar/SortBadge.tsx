'use client'

import { ArrowUpDown } from 'lucide-react'
import { useSortStore, SORT_LABELS, SORT_SHORT_LABELS } from '@/store/sortStore'

/**
 * Sidebar header affordance for the sort picker. Always present so the menu is
 * discoverable, but it only lights up in the accent colour when a sorted view
 * is actually active — in Manual it's a dull "Order" button and says nothing
 * about the mode, because Manual *is* the absence of a sorted view.
 */
export default function SortBadge({ onOpen }: { onOpen: (rect: DOMRect) => void }) {
  const sortMode = useSortStore((s) => s.mode)
  const sorted = sortMode !== 'manual'

  return (
    <button
      className={`flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[10px] font-medium transition-colors ${
        sorted
          ? 'border-accent/30 bg-accent/10 text-[var(--accent)] hover:bg-accent/20'
          : 'border-[var(--border)] text-[var(--icon-muted)] hover:bg-[var(--tab-hover)] hover:text-[var(--fg)]'
      }`}
      onClick={(e) => onOpen((e.currentTarget as HTMLElement).getBoundingClientRect())}
      title={sorted ? `Sorted view: ${SORT_LABELS[sortMode]} — click to change or save` : 'Sort files'}
    >
      <ArrowUpDown size={10} />
      {sorted ? SORT_SHORT_LABELS[sortMode] : 'Order'}
    </button>
  )
}
