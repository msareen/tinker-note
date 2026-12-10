import fs from 'fs/promises'
import path from 'path'
import type { FileTreeNode } from '@/types'
import { readAppState, setOrdering, normalizeOrdering } from '@/lib/appState'
import { isNotePath } from '@/lib/fileTypes'

const ORDER_FILE = '.order.json'

// Root folder uses 'userRoot' as its key; subfolders use their relative path (e.g. 'Notes')
export const ROOT_KEY = 'userRoot'

// Reserved key inside app-state ordering for the list of pinned full paths.
export const PINNED_KEY = '__pinned__'

/** Convert buildFileTree's `base` param ('' for root) to the app-state ordering key */
export function folderKey(base: string): string {
  return base === '' ? ROOT_KEY : base
}

/** Convert a relative item path to its parent's app-state ordering key */
function parentKey(itemPath: string): string {
  return itemPath.includes('/') ? itemPath.split('/').slice(0, -1).join('/') : ROOT_KEY
}

export async function readPinned(baseDir: string): Promise<string[]> {
  const ordering = await readOrdering(baseDir)
  const raw = ordering[PINNED_KEY]
  return Array.isArray(raw) ? raw.filter((p): p is string => typeof p === 'string') : []
}

export async function setPinned(
  baseDir: string,
  itemPath: string,
  pinned: boolean,
): Promise<string[]> {
  const ordering = await readOrdering(baseDir)
  const current = Array.isArray(ordering[PINNED_KEY]) ? ordering[PINNED_KEY] : []
  const next = pinned
    ? (current.includes(itemPath) ? current : [...current, itemPath])
    : current.filter((p) => p !== itemPath)
  ordering[PINNED_KEY] = next
  await writeOrdering(baseDir, ordering)
  return next
}

export async function readOrdering(baseDir: string): Promise<Record<string, string[]>> {
  const state = await readAppState(baseDir)
  if (Object.keys(state.ordering).length > 0) return state.ordering

  // Backward-compatible fallback for vaults that have not run migrate-schema yet.
  try {
    const raw = await fs.readFile(path.join(baseDir, ORDER_FILE), 'utf-8')
    const parsed = JSON.parse(raw)
    return normalizeOrdering(parsed)
  } catch {
    return {}
  }
}

export async function writeOrdering(
  baseDir: string,
  ordering: Record<string, string[]>,
): Promise<void> {
  await setOrdering(baseDir, ordering)
}

/** Walk the already-sorted tree and write app-state ordering on first run */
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
    if (key === PINNED_KEY) continue
    if (key.startsWith(itemPath + '/')) delete ordering[key]
  }

  if (Array.isArray(ordering[PINNED_KEY])) {
    ordering[PINNED_KEY] = ordering[PINNED_KEY].filter(
      (p) => p !== itemPath && !p.startsWith(itemPath + '/'),
    )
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
    if (key === PINNED_KEY) continue
    if (key.startsWith(oldPath + '/')) {
      ordering[newPath + key.slice(oldPath.length)] = ordering[key]
      delete ordering[key]
    }
  }

  if (Array.isArray(ordering[PINNED_KEY])) {
    ordering[PINNED_KEY] = ordering[PINNED_KEY].map((p) => {
      if (p === oldPath) return newPath
      if (p.startsWith(oldPath + '/')) return newPath + p.slice(oldPath.length)
      return p
    })
  }

  await writeOrdering(baseDir, ordering)
}

/**
 * Lists the entries of `folderRel` the way `buildFileTree` would (folders plus
 * `.md` files, hidden entries skipped) in the alphabetical order it falls back
 * to when a folder has no saved order.
 */
async function listOrderableNames(baseDir: string, folderRel: string): Promise<string[]> {
  const dir = folderRel ? path.join(baseDir, folderRel) : baseDir
  const entries = await fs.readdir(dir, { withFileTypes: true })
  return entries
    .filter((e) => !e.name.startsWith('.'))
    .filter((e) => e.isDirectory() || (e.isFile() && isNotePath(e.name)))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b))
}

/**
 * Moves `itemPath` to the front of its parent's saved order, so a freshly
 * created note or folder lands at the top of the folder it was made in instead
 * of being swallowed alphabetically in a large vault.
 *
 * When the parent has no saved order yet, its current alphabetical listing is
 * materialized first — otherwise writing a one-entry order would silently push
 * every existing sibling into the "unknown" tail.
 */
export async function prependToOrdering(baseDir: string, itemPath: string): Promise<void> {
  const ordering = await readOrdering(baseDir)
  const name = itemPath.includes('/') ? itemPath.split('/').pop()! : itemPath
  const folderRel = itemPath.includes('/') ? itemPath.split('/').slice(0, -1).join('/') : ''
  const pk = parentKey(itemPath)

  const siblings = ordering[pk] ?? (await listOrderableNames(baseDir, folderRel))
  ordering[pk] = [name, ...siblings.filter((n) => n !== name)]
  await writeOrdering(baseDir, ordering)
}
