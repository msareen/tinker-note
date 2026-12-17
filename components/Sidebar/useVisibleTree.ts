import { useMemo } from 'react'
import { usePluginStore } from '@/lib/plugins/registry'
import type { FileTreeNode } from '@/types'

/**
 * The tree as the file explorer shows it: without the folders a plugin keeps to itself
 * (`ctx.explorer.hide`, e.g. the Todo plugin's `Todos/`). Display only: the files are untouched and
 * every other consumer (search, sync, the CLI) still sees them.
 */
export function useVisibleTree(tree: FileTreeNode[]): FileTreeNode[] {
  const hidden = usePluginStore((s) => s.hiddenFolders)
  return useMemo(() => {
    if (hidden.length === 0) return tree
    const names = new Set(hidden.map((h) => h.path))
    // A hidden folder can sit one level down (inside a multi-folder workspace's first folder).
    const strip = (nodes: FileTreeNode[], depth: number): FileTreeNode[] =>
      nodes
        .filter((n) => !(n.type === 'folder' && names.has(n.path)))
        .map((n) => (depth === 0 && n.type === 'folder' && n.children && [...names].some((p) => p.startsWith(`${n.path}/`)) ? { ...n, children: strip(n.children, 1) } : n))
    return strip(tree, 0)
  }, [tree, hidden])
}
