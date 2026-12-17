'use client'

import { lazy, Suspense, useEffect } from 'react'
import { usePageStore, pageView } from '@/store/pageStore'
import { selectView, usePluginStore } from '@/lib/plugins/registry'

const MarketplacePage = lazy(() => import('./MarketplacePage'))

/** The plugin view a page shows, when the open page is a plugin's `page` view and it still exists. */
export function usePageView() {
  const page = usePageStore((s) => s.page)
  const id = pageView(page)
  return usePluginStore((s) => (id ? selectView(s, id) : undefined))
}

/** The content of the open page: a host page (the marketplace) or a plugin's `page` view. */
export function PageContent() {
  const page = usePageStore((s) => s.page)
  const view = usePageView()
  if (page === 'marketplace') return <MarketplacePage />
  if (view?.content.kind === 'react') return <div key={view.qualifiedId} className="flex flex-col flex-1 min-h-0" data-page-view={view.qualifiedId}>{view.content.render()}</div>
  return null
}

/**
 * Shows the open full page over the editor area. The note underneath stays mounted (see
 * `store/pageStore.ts`), so closing the page returns to it unchanged. Escape closes the page.
 */
export default function PageHost({ escapeCloses = true }: { escapeCloses?: boolean }) {
  const page = usePageStore((s) => s.page)
  const close = usePageStore((s) => s.close)
  const view = usePageView()
  const viewGone = !!pageView(page) && !view

  // A plugin page whose plugin was disabled or removed closes itself.
  useEffect(() => {
    if (viewGone) close()
  }, [viewGone, close])

  useEffect(() => {
    if (!page || !escapeCloses) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      // A dialog inside the page, or a field being typed in, handles its own Escape first.
      if (document.querySelector('[role="dialog"]')) return
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [page, close, escapeCloses])

  if (!page || viewGone) return null
  return (
    <div className="absolute inset-0 z-40 flex flex-col bg-[var(--bg)]" data-testid="page-host" data-page={page}>
      <Suspense fallback={null}>
        <PageContent />
      </Suspense>
    </div>
  )
}
