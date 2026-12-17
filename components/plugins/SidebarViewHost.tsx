'use client'

import { useMemo } from 'react'
import { usePluginStore } from '@/lib/plugins/registry'
import { useRibbonStore } from '@/store/ribbonStore'
import type { RegisteredView } from '@/lib/plugins/types'

/** The sidebar view to show: the one the user picked, else the first registered (the explorer). */
export function useActiveSidebarView(): RegisteredView | undefined {
  const views = usePluginStore((s) => s.views)
  const activeId = useRibbonStore((s) => s.activeView)
  return useMemo(() => {
    const sidebar = views.filter((v) => v.location === 'sidebar').sort((a, b) => a.order - b.order || a.qualifiedId.localeCompare(b.qualifiedId))
    return sidebar.find((v) => v.qualifiedId === activeId) ?? sidebar[0]
  }, [views, activeId])
}

/** Renders the active sidebar view's content inside the sidebar frame. */
export default function SidebarViewHost() {
  const view = useActiveSidebarView()
  if (!view) return null
  if (view.content.kind !== 'react') return null // sandboxed views are not rendered yet
  return <div key={view.qualifiedId} className="anim-fade flex flex-col flex-1 min-h-0" data-sidebar-view={view.qualifiedId}>{view.content.render()}</div>
}
