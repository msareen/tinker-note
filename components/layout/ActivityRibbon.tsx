'use client'

import { useState } from 'react'
import { Cloud, HardDrive, type LucideIcon } from 'lucide-react'
import { getHost, type ActivityItem } from '@/src/host'

const ICONS: Record<ActivityItem['icon'], LucideIcon> = { cloud: Cloud, disk: HardDrive }

/**
 * The narrow icon strip at the window's left edge, as in VS Code. Its items come
 * from the host, so the web app (no items) draws nothing and keeps its layout.
 */
export default function ActivityRibbon() {
  const items = getHost().activityItems ?? []
  const [busy, setBusy] = useState(false)
  if (items.length === 0) return null

  return (
    <nav
      aria-label="Mode"
      data-testid="activity-ribbon"
      className="flex flex-col items-center gap-1 py-2 w-12 shrink-0 border-r border-[var(--border)] bg-[var(--sidebar-bg)]"
    >
      {items.map((item) => {
        const Icon = ICONS[item.icon]
        return (
          <button
            key={item.id}
            type="button"
            data-testid={`activity-${item.id}`}
            aria-pressed={item.active}
            aria-label={item.title}
            title={item.title}
            disabled={busy}
            onClick={async () => {
              if (item.active || busy) return
              setBusy(true)
              try { await item.onSelect() } finally { setBusy(false) }
            }}
            className={`relative flex items-center justify-center w-12 h-11 transition-colors ${
              item.active
                ? 'text-[var(--accent)] cursor-default'
                : 'text-[var(--icon)] opacity-60 hover:opacity-100 hover:text-[var(--fg)]'
            }`}
          >
            {/* The active mode carries the accent bar on its left edge, like VS Code's current view. */}
            {item.active && <span className="absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-r bg-[var(--accent)]" />}
            <Icon size={22} strokeWidth={item.active ? 2.2 : 1.8} />
          </button>
        )
      })}
    </nav>
  )
}
