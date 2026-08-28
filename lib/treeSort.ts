import type { FileTreeNode } from '@/types'
import type { SortMode } from '@/store/sortStore'

/**
 * A folder carries no mtime of its own, so it sorts by the newest file anywhere
 * beneath it — which is what "recently worked on" means for a folder. An empty
 * folder has nothing to date and sorts as oldest.
 */
function newestMtime(node: FileTreeNode): number {
  if (node.type === 'file') return node.mtime ?? 0
  let newest = 0
  for (const child of node.children ?? []) {
    const m = newestMtime(child)
    if (m > newest) newest = m
  }
  return newest
}

function compare(a: FileTreeNode, b: FileTreeNode, mode: SortMode): number {
  switch (mode) {
    case 'name-asc':
      return a.name.localeCompare(b.name)
    case 'name-desc':
      return b.name.localeCompare(a.name)
    case 'modified-desc':
      return newestMtime(b) - newestMtime(a) || a.name.localeCompare(b.name)
    case 'modified-asc':
      return newestMtime(a) - newestMtime(b) || a.name.localeCompare(b.name)
    default:
      return 0
  }
}

/**
 * Returns a re-sorted copy of the tree for display. `manual` returns the input
 * untouched (identity, so memoized consumers don't re-render), keeping the
 * server's saved order authoritative; every other mode is a pure view — nothing
 * is written back to the vault.
 */
export function sortTree(nodes: FileTreeNode[], mode: SortMode): FileTreeNode[] {
  if (mode === 'manual') return nodes
  return [...nodes]
    .sort((a, b) => compare(a, b, mode))
    .map((n) => (n.children ? { ...n, children: sortTree(n.children, mode) } : n))
}

/**
 * Flattens a tree into one `{ folderPath, order }` entry per folder that has
 * children — the payload for committing a sorted view to the vault's own saved
 * order. Root is `''`, matching `PUT /api/order`.
 */
export function orderingFromTree(
  nodes: FileTreeNode[],
  folderPath = '',
): { folderPath: string; order: string[] }[] {
  if (nodes.length === 0) return []
  const out = [{ folderPath, order: nodes.map((n) => n.name) }]
  for (const node of nodes) {
    if (node.type === 'folder' && node.children?.length) {
      out.push(...orderingFromTree(node.children, node.path))
    }
  }
  return out
}
