import { useEffect } from 'react'
import { backend } from '@/lib/activeBackend'
import { useEditorStore } from '@/store/editorStore'

/**
 * Files change outside the app (another editor, git, a sync client). The rule
 * mirrors the sync engine's: a note being edited here is never overwritten.
 *  - tab clean  → reload it silently
 *  - tab dirty and the disk differs → the existing "edit conflict" dialog (keep mine / take disk)
 *  - file gone  → leave the tab open (its content is still the user's) and refresh the tree
 */
export function useExternalChanges(): void {
  useEffect(() => {
    return window.tinkerDesktop.local.onChanged(async (changed) => {
      window.dispatchEvent(new Event('tinker:tree-invalidated'))
      const { openTabs, updateTabContent, setConflict } = useEditorStore.getState()
      for (const path of changed) {
        const tab = openTabs.find((t) => t.path === path)
        if (!tab) continue
        const res = await backend().read(path)
        if (!res.ok) continue // deleted or moved: keep the tab as it is
        if (res.data.content === tab.content) {
          if (tab.serverMtime !== res.data.mtime && !tab.isDirty) updateTabContent(path, tab.content, res.data.mtime)
          continue
        }
        const latest = useEditorStore.getState().openTabs.find((t) => t.path === path)
        if (!latest) continue
        if (latest.isDirty) setConflict({ path, serverContent: res.data.content, serverMtime: res.data.mtime, localContent: latest.content })
        else updateTabContent(path, res.data.content, res.data.mtime)
      }
    })
  }, [])
}
