import { selectViews, usePluginStore, type ViewController } from '@/lib/plugins/registry'
import { useBottomPanelStore } from '@/store/bottomPanelStore'
import { useEditorStore } from '@/store/editorStore'
import { usePageStore, viewPage } from '@/store/pageStore'
import { useRibbonStore } from '@/store/ribbonStore'

/** The bottom view the panel is showing: the chosen one, else the first registered. */
function shownBottomId(): string | undefined {
  const chosen = useBottomPanelStore.getState().activeView
  return chosen ?? selectViews(usePluginStore.getState(), 'bottom')[0]?.qualifiedId
}

/**
 * What `ctx.views.show/hide/isShown` do: drive the sidebar and the bottom panel. Kept here, with the
 * stores, so plugin code never imports them (`lib/plugins/boundary.test.ts`).
 */
export const viewController: ViewController = {
  show(view) {
    if (view.location === 'page') {
      usePageStore.getState().open(viewPage(view.qualifiedId))
      // On a phone a page shows in the home screen, which is the sidebar overlay.
      if (typeof window !== 'undefined' && window.innerWidth < 1024) useEditorStore.getState().setSidebarOpen(true)
    } else if (view.location === 'bottom') {
      useBottomPanelStore.getState().show(view.qualifiedId)
    } else {
      useRibbonStore.getState().setActiveView(view.qualifiedId)
      useEditorStore.getState().setSidebarOpen(true)
    }
  },
  hide(view) {
    if (!this.isShown(view)) return
    if (view.location === 'page') usePageStore.getState().close()
    else if (view.location === 'bottom') useBottomPanelStore.getState().setOpen(false)
    else useEditorStore.getState().setSidebarOpen(false)
  },
  isShown(view) {
    if (view.location === 'page') return usePageStore.getState().page === viewPage(view.qualifiedId)
    if (view.location === 'bottom') return useBottomPanelStore.getState().open && shownBottomId() === view.qualifiedId
    return useEditorStore.getState().sidebarOpen && useRibbonStore.getState().activeView === view.qualifiedId
  },
}
