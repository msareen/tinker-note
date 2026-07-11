import type { SelectedItem } from '@/store/editorStore'

/**
 * Reads the currently visible, expanded file tree rows in document order.
 * Backs shift-click range-select — collapsed folders simply aren't mounted,
 * so this naturally reflects only what the user can see.
 */
export function getVisibleTreeOrder(): SelectedItem[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-tree-node]'))
    .filter((el) => el.dataset.path !== undefined)
    .map((el) => ({
      path: el.dataset.path!,
      type: el.dataset.type as 'file' | 'folder',
    }))
}
