'use client'

import { useMemo } from 'react'
import { closingProps, usePresence } from '@/lib/presence'
import { usePluginStore } from '@/lib/plugins/registry'
import type { RegisteredView } from '@/lib/plugins/types'
import { MIN_PANEL_HEIGHT, useBottomPanelStore } from '@/store/bottomPanelStore'

/** The bottom view being shown (the chosen one, else the first registered), or undefined when there are none. */
export function useActiveBottomView(): RegisteredView | undefined {
  const views = usePluginStore((s) => s.views)
  const activeId = useBottomPanelStore((s) => s.activeView)
  return useMemo(() => {
    const bottom = views.filter((v) => v.location === 'bottom').sort((a, b) => a.order - b.order || a.qualifiedId.localeCompare(b.qualifiedId))
    return bottom.find((v) => v.qualifiedId === activeId) ?? bottom[0]
  }, [views, activeId])
}

/**
 * The panel under the editor. It owns the frame (height, drag-to-resize, a view switcher when
 * more than one plugin has a bottom view); the view draws everything inside, including its own
 * header, and closes the panel through `useBottomPanelStore`.
 */
export default function BottomPanelHost() {
  const views = usePluginStore((s) => s.views)
  const { open, height, setHeight, show } = useBottomPanelStore()
  const view = useActiveBottomView()
  const bottomViews = useMemo(() => views.filter((v) => v.location === 'bottom'), [views])

  // Closing slides the panel down before it is removed.
  const presence = usePresence(open)

  if (!presence.mounted || !view || view.content.kind !== 'react') return null

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault()
    const startY = e.clientY
    const startH = height
    const move = (ev: MouseEvent) => setHeight(Math.min(Math.round(window.innerHeight * 0.75), Math.max(MIN_PANEL_HEIGHT, startH + (startY - ev.clientY))))
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  return (
    <section
      data-testid="bottom-panel"
      data-bottom-view={view.qualifiedId}
      aria-label={view.title}
      className="anim-rise relative flex flex-col shrink-0 border-t border-[var(--border)] bg-[var(--sidebar-bg)]"
      style={{ height }}
      {...closingProps(presence.closing)}
    >
      <div className="absolute -top-1 left-0 right-0 h-2 cursor-row-resize z-10" data-testid="bottom-panel-resize" onMouseDown={startResize} />
      {bottomViews.length > 1 && (
        <div role="tablist" className="flex items-center gap-1 px-2 h-7 shrink-0 border-b border-[var(--border)]">
          {bottomViews.map((v) => (
            <button
              key={v.qualifiedId}
              role="tab"
              aria-selected={v.qualifiedId === view.qualifiedId}
              onClick={() => show(v.qualifiedId)}
              className={`px-2 h-6 rounded-sm text-xs ${v.qualifiedId === view.qualifiedId ? 'bg-[var(--bg)] text-[var(--fg)] ring-1 ring-[var(--border)]' : 'text-[var(--icon)] hover:bg-[var(--tab-hover)]'}`}
            >
              {v.title}
            </button>
          ))}
        </div>
      )}
      <div key={view.qualifiedId} className="anim-fade flex flex-col flex-1 min-h-0">{view.content.render()}</div>
    </section>
  )
}
