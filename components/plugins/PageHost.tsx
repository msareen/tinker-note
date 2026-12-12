'use client'

import { lazy, Suspense, useEffect } from 'react'
import { usePageStore } from '@/store/pageStore'

const MarketplacePage = lazy(() => import('./MarketplacePage'))

/**
 * Shows the open full page over the editor area. The note underneath stays mounted (see
 * `store/pageStore.ts`), so closing the page returns to it unchanged. Escape closes the page.
 */
export default function PageHost() {
  const page = usePageStore((s) => s.page)
  const close = usePageStore((s) => s.close)

  useEffect(() => {
    if (!page) return
    const onKey = (e: KeyboardEvent) => {
      // A dialog inside the page handles its own Escape first.
      if (e.key === 'Escape' && !document.querySelector('[role="dialog"]')) close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [page, close])

  if (!page) return null
  return (
    <div className="absolute inset-0 z-40 flex flex-col bg-[var(--bg)]" data-testid="page-host" data-page={page}>
      <Suspense fallback={null}>{page === 'marketplace' && <MarketplacePage />}</Suspense>
    </div>
  )
}
