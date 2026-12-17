import type { SelectedItem } from '@/store/editorStore'

/**
 * Reads the currently visible, expanded file tree rows in document order.
 * Backs shift-click range-select — collapsed folders simply aren't mounted,
 * so this naturally reflects only what the user can see.
 */
export function getVisibleTreeOrder(): SelectedItem[] {
  // The same file can appear more than once in the DOM (e.g. in the Pinned or
  // Recent sections as well as the main tree). Dedupe by path, keeping the last
  // occurrence so the returned order matches the main tree — otherwise
  // shift-range selection anchored on a pinned/recent row spans the wrong range.
  const byPath = new Map<string, SelectedItem>()
  for (const el of document.querySelectorAll<HTMLElement>('[data-tree-node]:not([inert] *)')) {
    if (el.dataset.path === undefined) continue
    const item: SelectedItem = {
      path: el.dataset.path,
      type: el.dataset.type as 'file' | 'folder',
    }
    byPath.delete(item.path)
    byPath.set(item.path, item)
  }
  return Array.from(byPath.values())
}
