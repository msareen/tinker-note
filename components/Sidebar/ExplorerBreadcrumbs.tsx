'use client'

import { useEffect, useRef } from 'react'
import { ArrowLeft, ChevronRight, Home } from 'lucide-react'

/**
 * Where the folder (column) view is: the top level, then one crumb per open folder. Clicking a
 * crumb closes the columns to its right; the back button closes the newest one. The last crumb is
 * the folder you are in.
 */
export default function ExplorerBreadcrumbs({
  folders,
  onGoTo,
  onBack,
}: {
  /** Full paths of the open folders, outermost first (the top level is implicit). */
  folders: string[]
  /** Keep this many folders open (0 = top level). */
  onGoTo: (depth: number) => void
  onBack: () => void
}) {
  const strip = useRef<HTMLOListElement>(null)

  // A deep path can be wider than the sidebar: keep the folder you are in in view.
  useEffect(() => {
    const el = strip.current
    if (el) el.scrollTo({ left: el.scrollWidth })
  }, [folders.length])

  const atTop = folders.length === 0
  const crumb = 'flex items-center gap-1 h-6 px-1.5 rounded-sm text-xs shrink-0 hover:bg-[var(--tab-hover)] hover:text-[var(--fg)]'

  return (
    <nav aria-label="Folder path" data-testid="explorer-breadcrumbs" className="flex items-center gap-1 px-2 py-1 border-b border-[var(--border)]">
      <button
        type="button"
        data-testid="explorer-back"
        onClick={onBack}
        disabled={atTop}
        title={atTop ? 'Already at the top' : 'Back (close the newest folder column)'}
        aria-label="Back"
        className="p-1 rounded-sm shrink-0 text-[var(--icon)] hover:bg-[var(--tab-hover)] hover:text-[var(--fg)] disabled:opacity-30 disabled:pointer-events-none"
      >
        <ArrowLeft size={14} />
      </button>
      <ol ref={strip} className="flex items-center min-w-0 flex-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <li className="flex items-center shrink-0">
          <button
            type="button"
            data-testid="crumb-0"
            onClick={() => onGoTo(0)}
            aria-current={atTop ? 'location' : undefined}
            title="Top level"
            className={`${crumb} ${atTop ? 'text-[var(--fg)] font-medium' : 'text-[var(--icon)]'}`}
          >
            <Home size={13} />
          </button>
        </li>
        {folders.map((path, i) => {
          const name = path.split('/').pop() || path
          const here = i === folders.length - 1
          return (
            <li key={path} className="flex items-center shrink-0">
              <ChevronRight size={12} className="text-[var(--icon-muted)] shrink-0" aria-hidden />
              <button
                type="button"
                data-testid={`crumb-${i + 1}`}
                onClick={() => onGoTo(i + 1)}
                aria-current={here ? 'location' : undefined}
                title={path}
                className={`${crumb} ${here ? 'text-[var(--fg)] font-medium' : 'text-[var(--icon)]'}`}
              >
                <span className="truncate max-w-[140px]">{name}</span>
              </button>
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
