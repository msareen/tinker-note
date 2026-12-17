import { create } from 'zustand'

/**
 * A full page shown over the editor area instead of a note (the plugin marketplace now; user
 * settings next). The app shows one document at a time rather than a tab strip, so a page behaves
 * like a note you open: it replaces the editor area until you close it or open a note. The note
 * underneath stays mounted, so unsaved text and the cursor are exactly where you left them.
 */
export type PageId = 'marketplace' | `view:${string}`

/** The page that shows a plugin's `page` view (`lib/plugins/types.ts` `ViewSpec.location`). */
export const viewPage = (qualifiedId: string): PageId => `view:${qualifiedId}`

/** The qualified view id a page shows, when it is a plugin view page. */
export const pageView = (page: PageId | null): string | null => (page?.startsWith('view:') ? page.slice(5) : null)

/** The ribbon item (qualified id) that opens a host page, so it can be drawn pressed while its page is open. */
export const PAGE_RIBBON_ITEM: Partial<Record<PageId, string>> = {
  marketplace: 'plugins.marketplace',
}

interface PageStore {
  page: PageId | null
  open: (page: PageId) => void
  close: () => void
  /** Opens the page, or closes it if it is already the one showing. */
  toggle: (page: PageId) => void
}

export const usePageStore = create<PageStore>((set, get) => ({
  page: null,
  open: (page) => set({ page }),
  close: () => set({ page: null }),
  toggle: (page) => set({ page: get().page === page ? null : page }),
}))
