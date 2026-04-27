import fs from 'fs/promises'
import path from 'path'
import type { FileTreeNode } from '@/types'

const ORDER_FILE = '.order.json'

// Root folder uses 'userRoot' as its key; subfolders use their relative path (e.g. 'Notes')
export const ROOT_KEY = 'userRoot'

/** Convert buildFileTree's `base` param ('' for root) to the .order.json key */
export function folderKey(base: string): string {
  return base === '' ? ROOT_KEY : base
}

/** Convert a relative item path to its parent's .order.json key */
function parentKey(itemPath: string): string {
  return itemPath.includes('/') ? itemPath.split('/').slice(0, -1).join('/') : ROOT_KEY
}

export async function readOrdering(baseDir: string): Promise<Record<string, string[]>> {
  try {
    const raw = await fs.readFile(path.join(baseDir, ORDER_FILE), 'utf-8')
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

export async function writeOrdering(
  baseDir: string,
  ordering: Record<string, string[]>,
): Promise<void> {
  await fs.writeFile(path.join(baseDir, ORDER_FILE), JSON.stringify(ordering, null, 2), 'utf-8')
}

/** Walk the already-sorted tree and write .order.json on first run */
export async function initializeOrdering(
  baseDir: string,
  tree: FileTreeNode[],
): Promise<void> {
  const existing = await readOrdering(baseDir)
  if (Object.keys(existing).length > 0) return

  const ordering: Record<string, string[]> = {}

  function extract(nodes: FileTreeNode[], base: string): void {
    ordering[folderKey(base)] = nodes.map((n) => n.name)
    for (const node of nodes) {
      if (node.type === 'folder' && node.children) {
        extract(node.children, node.path)
      }
    }
  }

  extract(tree, '')
  await writeOrdering(baseDir, ordering)
}

export async function removeFromOrdering(baseDir: string, itemPath: string): Promise<void> {
  const ordering = await readOrdering(baseDir)
  const name = itemPath.includes('/') ? itemPath.split('/').pop()! : itemPath
  const pk = parentKey(itemPath)

  if (ordering[pk]) {
    ordering[pk] = ordering[pk].filter((n) => n !== name)
    if (ordering[pk].length === 0) delete ordering[pk]
  }

  delete ordering[itemPath]
  for (const key of Object.keys(ordering)) {
    if (key.startsWith(itemPath + '/')) delete ordering[key]
  }

  await writeOrdering(baseDir, ordering)
}

export async function renameInOrdering(
  baseDir: string,
  oldPath: string,
  newPath: string,
): Promise<void> {
  const ordering = await readOrdering(baseDir)
  const oldName = oldPath.includes('/') ? oldPath.split('/').pop()! : oldPath
  const newName = newPath.includes('/') ? newPath.split('/').pop()! : newPath
  const oldParent = parentKey(oldPath)
  const newParent = parentKey(newPath)

  if (oldParent === newParent) {
    if (ordering[oldParent]) {
      ordering[oldParent] = ordering[oldParent].map((n) => (n === oldName ? newName : n))
    }
  } else {
    if (ordering[oldParent]) {
      ordering[oldParent] = ordering[oldParent].filter((n) => n !== oldName)
      if (ordering[oldParent].length === 0) delete ordering[oldParent]
    }
  }

  if (ordering[oldPath] !== undefined) {
    ordering[newPath] = ordering[oldPath]
    delete ordering[oldPath]
  }
  for (const key of Object.keys(ordering)) {
    if (key.startsWith(oldPath + '/')) {
      ordering[newPath + key.slice(oldPath.length)] = ordering[key]
      delete ordering[key]
    }
  }

  await writeOrdering(baseDir, ordering)
}
