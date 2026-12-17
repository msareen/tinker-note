'use client'

import { useMemo } from 'react'
import PluginIcon from '@/components/plugins/PluginIcon'
import { usePluginStore, selectMobileItems } from '@/lib/plugins/registry'
import { pageView, usePageStore, viewPage } from '@/store/pageStore'
import { useRibbonStore } from '@/store/ribbonStore'
import RibbonBadge, { withBadge } from './RibbonBadge'

/**
 * The phone's section bar, just above the +, camera and mic actions: the ribbon items that asked for it (`mobile: true`), e.g. Notes
 * (the explorer) and Todos. Drawn only when there are at least two, so the phone layout is
 * unchanged until a plugin adds one. A `page` view shows full screen on the home screen; a
 * `sidebar` view replaces the file tree.
 */
export default function MobileNavBar() {
  const ribbon = usePluginStore((s) => s.ribbon)
  const views = usePluginStore((s) => s.views)
  const items = useMemo(() => selectMobileItems({ ribbon, views } as Parameters<typeof selectMobileItems>[0]), [ribbon, views])
  const page = usePageStore((s) => s.page)
  const openPage = usePageStore((s) => s.open)
  const closePage = usePageStore((s) => s.close)
  const activeSidebar = useRibbonStore((s) => s.activeView)
  const setActiveView = useRibbonStore((s) => s.setActiveView)

  if (items.length < 2) return null

  const shownPage = pageView(page)
  const sidebarIds = items.filter((i) => views.find((v) => v.qualifiedId === i.view)?.location === 'sidebar').map((i) => i.view!)
  const shownSidebar = activeSidebar && sidebarIds.includes(activeSidebar) ? activeSidebar : sidebarIds[0]

  return (
    <nav
      aria-label="Sections"
      data-testid="mobile-nav"
      className="shrink-0 flex items-stretch border-t border-[var(--border)] bg-[var(--sidebar-bg)]"
    >
      {items.map((item) => {
        const location = views.find((v) => v.qualifiedId === item.view)?.location
        const active = location === 'page' ? shownPage === item.view : !shownPage && shownSidebar === item.view
        return (
          <button
            key={item.qualifiedId}
            data-testid={`mobile-nav-${item.qualifiedId}`}
            aria-current={active ? 'page' : undefined}
            aria-label={withBadge(item.shortTitle ?? item.title, item.badge)}
            onClick={() => {
              if (location === 'page') openPage(viewPage(item.view!))
              else {
                closePage()
                setActiveView(item.view!)
              }
            }}
            className={`group flex-1 flex flex-col items-center justify-center gap-0.5 py-1.5 text-[11px] transition-colors ${active ? 'text-[var(--accent)]' : 'text-[var(--icon)]'}`}
          >
            <span className="relative flex transition-[scale] duration-150 group-active:scale-90">
              <PluginIcon icon={item.icon} size={20} />
              <RibbonBadge badge={item.badge} className="-top-1.5 -right-2.5" />
            </span>
            {item.shortTitle ?? item.title}
          </button>
        )
      })}
    </nav>
  )
}
