import type { FileTreeNode } from '@/types'
import { getChildrenAtPath } from './treeOrdering'
import { offlineRenameFile } from './offlineMutations'

/**
 * Given a set of source paths that a drag may span (a multi-selection), return
 * only the top-level ones — i.e. drop any path whose ancestor is also being
 * moved, so we never try to move a folder and one of its own descendants at
 * once (the descendant move would fail once its parent has relocated).
 */
function topLevelPaths(paths: string[]): string[] {
  const set = new Set(paths)
  return paths.filter((p) => {
    const parts = p.split('/')
    for (let i = 1; i < parts.length; i++) {
      if (set.has(parts.slice(0, i).join('/'))) return false
    }
    return true
  })
}

export interface MoveResult {
  moved: { oldPath: string; newPath: string }[]
}

/**
 * Moves one or more items into `targetDir` (`''` = vault root), applying the
 * optimistic local mutation, persisting the new sibling order, and renaming any
 * open tabs. Shared by the tree view and the column/folder view so both behave
 * identically for single and multi-selection drags.
 */
export async function moveItemsIntoFolder(opts: {
  tree: FileTreeNode[]
  movingPaths: string[]
  targetDir: string
  applyMoveLocal: (oldPath: string, newPath: string, targetOrder: string[]) => void
  renameTab: (oldPath: string, newPath: string) => void
}): Promise<MoveResult> {
  const { tree, targetDir, applyMoveLocal, renameTab } = opts
  const targetOrder = (getChildrenAtPath(tree, targetDir) ?? []).map((n) => n.name)
  const moved: { oldPath: string; newPath: string }[] = []

  for (const src of topLevelPaths(opts.movingPaths)) {
    const filename = src.split('/').pop()!
    const srcParent = src.includes('/') ? src.split('/').slice(0, -1).join('/') : ''
    // Already in the target folder, or an attempt to drop a folder into itself
    // or one of its own descendants — skip.
    if (srcParent === targetDir) continue
    if (src === targetDir || targetDir === src || targetDir.startsWith(src + '/')) continue

    const newPath = targetDir ? `${targetDir}/${filename}` : filename
    const existing = targetOrder.indexOf(filename)
    if (existing !== -1) targetOrder.splice(existing, 1)
    targetOrder.push(filename)

    applyMoveLocal(src, newPath, [...targetOrder])
    try {
      await offlineRenameFile(src, newPath)
    } catch {
      /* surface via tree refresh */
    }
    renameTab(src, newPath)
    moved.push({ oldPath: src, newPath })
  }

  if (moved.length > 0) {
    await fetch('/api/order', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folderPath: targetDir, order: targetOrder }),
    })
  }

  return { moved }
}
