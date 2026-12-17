import { useMemo } from 'react'
import { usePluginStore } from '@/lib/plugins/registry'
import type { FileTreeNode } from '@/types'

/**
 * The tree as the file explorer shows it: without the top-level folders a plugin keeps to itself
 * (`ctx.explorer.hide`, e.g. the Todo plugin's `Todos/`). Display only: the files are untouched and
 * every other consumer (search, sync, the CLI) still sees them.
 */
export function useVisibleTree(tree: FileTreeNode[]): FileTreeNode[] {
  const hidden = usePluginStore((s) => s.hiddenFolders)
  return useMemo(() => {
    if (hidden.length === 0) return tree
    const names = new Set(hidden.map((h) => h.path))
    return tree.filter((n) => !(n.type === 'folder' && names.has(n.path)))
  }, [tree, hidden])
}
