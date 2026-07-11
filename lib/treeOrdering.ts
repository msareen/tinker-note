import type { FileTreeNode } from '@/types'

export const ROOT_KEY = 'userRoot'

export function folderKey(parentPath: string): string {
  return parentPath === '' ? ROOT_KEY : parentPath
}

export function parentOf(itemPath: string): string {
  return itemPath.includes('/') ? itemPath.split('/').slice(0, -1).join('/') : ''
}

export function nameOf(itemPath: string): string {
  return itemPath.includes('/') ? itemPath.split('/').pop()! : itemPath
}

export function getChildrenAtPath(tree: FileTreeNode[], folderPath: string): FileTreeNode[] | null {
  if (folderPath === '') return tree
  for (const node of tree) {
    if (node.type === 'folder' && node.path === folderPath) return node.children ?? []
    if (node.children) {
      const found = getChildrenAtPath(node.children, folderPath)
      if (found) return found
    }
  }
  return null
}

function withChildren(
  tree: FileTreeNode[],
  folderPath: string,
  next: FileTreeNode[],
): FileTreeNode[] {
  if (folderPath === '') return next
  return tree.map((node) => {
    if (node.type === 'folder' && node.path === folderPath) {
      return { ...node, children: next }
    }
    if (node.children) {
      const updated = withChildren(node.children, folderPath, next)
      if (updated !== node.children) return { ...node, children: updated }
    }
    return node
  })
}

export function reorderInTree(
  tree: FileTreeNode[],
  folderPath: string,
  order: string[],
): FileTreeNode[] {
  const siblings = getChildrenAtPath(tree, folderPath)
  if (!siblings) return tree
  const byName = new Map(siblings.map((n) => [n.name, n]))
  const reordered: FileTreeNode[] = []
  for (const name of order) {
    const node = byName.get(name)
    if (node) {
      reordered.push(node)
      byName.delete(name)
    }
  }
  for (const node of siblings) {
    if (byName.has(node.name)) reordered.push(node)
  }
  return withChildren(tree, folderPath, reordered)
}

function rewritePaths(node: FileTreeNode, oldPrefix: string, newPrefix: string): FileTreeNode {
  const newPath =
    node.path === oldPrefix
      ? newPrefix
      : newPrefix + node.path.slice(oldPrefix.length)
  const children = node.children?.map((c) => rewritePaths(c, oldPrefix, newPrefix))
  return { ...node, path: newPath, ...(children ? { children } : {}) }
}

function removeFromTree(
  tree: FileTreeNode[],
  itemPath: string,
): { next: FileTreeNode[]; removed: FileTreeNode | null } {
  const parent = parentOf(itemPath)
  const siblings = getChildrenAtPath(tree, parent)
  if (!siblings) return { next: tree, removed: null }
  const removed = siblings.find((n) => n.path === itemPath) ?? null
  if (!removed) return { next: tree, removed: null }
  const next = siblings.filter((n) => n !== removed)
  return { next: withChildren(tree, parent, next), removed }
}

export function moveInTree(
  tree: FileTreeNode[],
  oldPath: string,
  newPath: string,
  targetOrder: string[],
): FileTreeNode[] {
  const { next: removedTree, removed } = removeFromTree(tree, oldPath)
  if (!removed) return tree
  const moved = rewritePaths(removed, oldPath, newPath)
  const targetParent = parentOf(newPath)
  const siblings = getChildrenAtPath(removedTree, targetParent)
  if (!siblings) return tree
  const filtered = siblings.filter((n) => n.name !== moved.name)
  const byName = new Map<string, FileTreeNode>(filtered.map((n) => [n.name, n]))
  byName.set(moved.name, moved)
  const reordered: FileTreeNode[] = []
  for (const name of targetOrder) {
    const node = byName.get(name)
    if (node) {
      reordered.push(node)
      byName.delete(name)
    }
  }
  for (const node of filtered) {
    if (byName.has(node.name)) reordered.push(node)
  }
  if (byName.has(moved.name)) reordered.push(moved)
  return withChildren(removedTree, targetParent, reordered)
}

export function reorderInOrdering(
  ordering: Record<string, string[]>,
  folderPath: string,
  order: string[],
): Record<string, string[]> {
  return { ...ordering, [folderKey(folderPath)]: [...order] }
}

export function moveInOrdering(
  ordering: Record<string, string[]>,
  oldPath: string,
  newPath: string,
  targetOrder: string[],
): Record<string, string[]> {
  const next: Record<string, string[]> = {}
  const oldName = nameOf(oldPath)
  const oldParentKey = folderKey(parentOf(oldPath))
  const newParentKey = folderKey(parentOf(newPath))

  for (const [k, v] of Object.entries(ordering)) {
    if (k === oldPath) {
      next[newPath] = [...v]
    } else if (k.startsWith(oldPath + '/')) {
      next[newPath + k.slice(oldPath.length)] = [...v]
    } else {
      next[k] = [...v]
    }
  }

  if (next[oldParentKey]) {
    const filtered = next[oldParentKey].filter((n) => n !== oldName)
    if (filtered.length === 0) delete next[oldParentKey]
    else next[oldParentKey] = filtered
  }

  next[newParentKey] = [...targetOrder]

  return next
}

export function rewritePinnedForMove(
  pinned: string[],
  oldPath: string,
  newPath: string,
): string[] {
  return pinned.map((p) => {
    if (p === oldPath) return newPath
    if (p.startsWith(oldPath + '/')) return newPath + p.slice(oldPath.length)
    return p
  })
}

export function orderingsEqual(
  a: Record<string, string[]>,
  b: Record<string, string[]>,
): boolean {
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  for (const k of keys) {
    const av = a[k]
    const bv = b[k]
    if (!bv || av.length !== bv.length) return false
    for (let i = 0; i < av.length; i++) {
      if (av[i] !== bv[i]) return false
    }
  }
  return true
}
