'use client'

import { lazy, Suspense, useEffect, useRef } from 'react'
import { closingProps, usePresence } from '@/lib/presence'
import { usePageStore, pageView, type PageId } from '@/store/pageStore'
import { selectView, usePluginStore } from '@/lib/plugins/registry'

const MarketplacePage = lazy(() => import('./MarketplacePage'))

/**
 * The plugin view a page shows, when the open page is a plugin's `page` view and it still exists.
 * `shown` overrides the store's page (PageHost passes the page it is still fading out).
 */
export function usePageView(shown?: PageId | null) {
  const open = usePageStore((s) => s.page)
  const page = shown === undefined ? open : shown
  const id = pageView(page)
  return usePluginStore((s) => (id ? selectView(s, id) : undefined))
}

/** The content of the open page: a host page (the marketplace) or a plugin's `page` view. */
export function PageContent({ shown }: { shown?: PageId | null } = {}) {
  const open = usePageStore((s) => s.page)
  const page = shown === undefined ? open : shown
  const view = usePageView(page)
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
      if (document.querySelector('[role="dialog"]:not([inert] *, [inert])')) return
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [page, close, escapeCloses])

  // Closing fades the page out over the note: the last page stays drawn until it has gone.
  const showing = !!page && !viewGone
  const lastPage = useRef(page)
  if (showing) lastPage.current = page
  const presence = usePresence(showing)

  if (!presence.mounted || !lastPage.current) return null
  const shown = lastPage.current
  return (
    <div
      key={shown}
      className="anim-rise absolute inset-0 z-40 flex flex-col bg-[var(--bg)]"
      data-testid="page-host"
      data-page={presence.closing ? undefined : shown}
      {...closingProps(presence.closing)}
    >
      <Suspense fallback={null}>
        <PageContent shown={shown} />
      </Suspense>
    </div>
  )
}
