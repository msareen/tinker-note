/**
 * Reordering an item inside its folder (the sidebar's manual order), shared by
 * the CLI's `reorder` command and the MCP `reorder_note` tool.
 *
 * The server's file tree already comes back in that order (saved order first,
 * unknown names alphabetically after), so the current order is read from the
 * tree and the folder's full list is written back with `PUT /api/order`. Writing
 * the full list matters for a folder that has no saved order yet: a partial list
 * would push every unnamed sibling to the end.
 */
import type { TinkerClient, TreeNode } from './api.js'

/** Where an item goes: an end of its folder, a 1-based position, or next to a sibling (a vault path). */
export type ReorderTarget =
  | { position: 'top' | 'bottom' | number }
  | { before: string }
  | { after: string }

/** A request that can't be carried out (missing path, sibling in another folder, …). The message is meant for the user. */
export class ReorderError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ReorderError'
  }
}

const baseName = (p: string) => p.split('/').pop()!
const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')

/** Vault paths are relative: drop leading `/` or `./` and trailing `/`. */
export function normalizeVaultPath(p: string): string {
  return p.trim().replace(/^(\.\/|\/)+/, '').replace(/\/+$/, '')
}

/**
 * Finds the folder holding `itemPath` and that folder's children, in the order
 * the server returned them. `null` when the path isn't in the tree.
 */
export function findSiblings(tree: TreeNode[], itemPath: string): { folder: string; names: string[] } | null {
  const visit = (nodes: TreeNode[], folder: string): { folder: string; names: string[] } | null => {
    if (nodes.some((n) => n.path === itemPath)) return { folder, names: nodes.map((n) => n.name) }
    for (const n of nodes) {
      if (n.type === 'folder' && n.children?.length && itemPath.startsWith(n.path + '/')) {
        const found = visit(n.children, n.path)
        if (found) return found
      }
    }
    return null
  }
  return visit(tree, '')
}

/** Returns `names` with `name` moved to `target`. Pure. Throws {@link ReorderError}. */
export function reorderNames(names: string[], name: string, target: ReorderTarget, folder: string): string[] {
  if (!names.includes(name)) throw new ReorderError(`"${name}" is not in ${folder || 'the vault root'}`)
  const rest = names.filter((n) => n !== name)
  let index: number
  if ('position' in target) {
    const p = target.position
    if (p === 'top') index = 0
    else if (p === 'bottom') index = rest.length
    else index = Math.min(Math.max(Math.floor(p), 1), rest.length + 1) - 1
  } else {
    const siblingPath = 'before' in target ? target.before : target.after
    if (parentOf(siblingPath) !== folder) {
      throw new ReorderError(
        `"${siblingPath}" is not in the same folder as the item (${folder || 'vault root'}). Reordering only changes the order inside one folder; move it to the other folder first (move_note, or \`tinkernote mv\`).`
      )
    }
    const sibling = baseName(siblingPath)
    if (sibling === name) throw new ReorderError('An item cannot be placed before or after itself')
    const at = rest.indexOf(sibling)
    if (at === -1) throw new ReorderError(`No note or folder at "${siblingPath}"`)
    index = 'before' in target ? at : at + 1
  }
  return [...rest.slice(0, index), name, ...rest.slice(index)]
}

export interface ReorderResult {
  /** The item's vault path, normalized. */
  path: string
  /** The folder it is in; `''` is the vault root. */
  folder: string
  /** Its new 1-based position. */
  position: number
  /** The folder's full new order (names). */
  order: string[]
}

/**
 * Moves `itemPath` to `target` inside its folder and saves the folder's order.
 * Throws {@link ReorderError} for a request that can't be done, and the client's
 * own errors for a failed request.
 */
export async function reorderInFolder(client: TinkerClient, itemPath: string, target: ReorderTarget): Promise<ReorderResult> {
  const path = normalizeVaultPath(itemPath)
  const normalized: ReorderTarget =
    'before' in target
      ? { before: normalizeVaultPath(target.before) }
      : 'after' in target
        ? { after: normalizeVaultPath(target.after) }
        : target
  const siblings = findSiblings((await client.listTree()).tree ?? [], path)
  if (!siblings) throw new ReorderError(`No note or folder at "${path}"`)
  const order = reorderNames(siblings.names, baseName(path), normalized, siblings.folder)
  await client.setFolderOrder(siblings.folder, order)
  return { path, folder: siblings.folder, position: order.indexOf(baseName(path)) + 1, order }
}

/** `moved <path> to position N in <folder>` followed by a numbered list of the new order. */
export function formatReorder(r: ReorderResult): string {
  return `moved ${r.path} to position ${r.position} in ${r.folder || 'vault root'}\n${r.order.map((name, i) => `${i + 1}. ${name}`).join('\n')}`
}
