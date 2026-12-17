import { useEffect } from 'react'
import { useEditorStore } from './editorStore'
import { usePageStore } from './pageStore'

/**
 * On a desktop-size screen a page (Todos, Plugins) and the sidebar (the file explorer, or another
 * sidebar view) are one switch, like VS Code's activity bar, never both showing:
 *
 * - opening a page tucks the sidebar away, remembering whether it was open;
 * - closing the page (the ribbon, opening a note, Escape) brings it back if it was;
 * - opening the sidebar (its ribbon icon, the header's sidebar button) closes the page.
 *
 * Going from one page to another keeps what was remembered. Returns the unsubscriber. The phone
 * doesn't use this: there a page is drawn inside the home screen, which `sidebarOpen` shows.
 */
export function linkPageAndSidebar(): () => void {
  let page = usePageStore.getState().page
  let reopenSidebar = false
  const offPage = usePageStore.subscribe((s) => {
    if (s.page === page) return
    const before = page
    page = s.page
    const editor = useEditorStore.getState()
    if (s.page && !before) {
      reopenSidebar = editor.sidebarOpen
      if (editor.sidebarOpen) editor.setSidebarOpen(false)
    } else if (!s.page && before) {
      // Only ever reopens: something may have opened the sidebar already (which closed the page).
      if (reopenSidebar && !editor.sidebarOpen) editor.setSidebarOpen(true)
      reopenSidebar = false
    }
  })
  const offSidebar = useEditorStore.subscribe((s, prev) => {
    if (!s.sidebarOpen || prev.sidebarOpen || !usePageStore.getState().page) return
    reopenSidebar = false
    usePageStore.getState().close()
  })
  return () => {
    offPage()
    offSidebar()
  }
}

/** `linkPageAndSidebar` for as long as the calling (desktop) shell is mounted. */
export function usePageSidebarSwitch(): void {
  useEffect(() => linkPageAndSidebar(), [])
}
