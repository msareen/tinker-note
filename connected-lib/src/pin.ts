/**
 * Pinning a note or folder (the app's pin, which keeps the item at hand in the
 * sidebar), shared by the CLI's `pin`/`unpin`/`pinned` commands and the MCP
 * `pin_note`/`unpin_note`/`list_pinned` tools.
 *
 * Pins are a list of vault paths kept with the vault's sidebar state
 * (`.app-state.json`, `ordering.__pinned__`); `GET /api/files` returns it as
 * `pinned`, and `PUT /api/order/pin` adds or removes one path. The server
 * follows renames and deletes, so a pin moves with its note.
 */
import type { TinkerClient, TreeNode } from './api.js'
import { normalizeVaultPath } from './order.js'

/** A request that can't be carried out (no such note or folder). The message is meant for the user. */
export class PinError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PinError'
  }
}

export interface PinnedItem {
  path: string
  type: 'file' | 'folder'
}

export interface PinResult {
  /** The item's vault path, normalized. */
  path: string
  /** Whether it is pinned now. */
  pinned: boolean
  /** False when nothing had to change (already pinned, or not pinned to begin with). */
  changed: boolean
  /** Every pinned item after the change, in pin order. */
  list: PinnedItem[]
}

function indexTree(tree: TreeNode[]): Map<string, TreeNode['type']> {
  const types = new Map<string, TreeNode['type']>()
  const visit = (nodes: TreeNode[]) => {
    for (const n of nodes) {
      types.set(n.path, n.type)
      if (n.children?.length) visit(n.children)
    }
  }
  visit(tree)
  return types
}

/** The pinned paths that still exist in the tree, with their type. A stale entry is left out. */
function pinnedItems(pinned: string[] | undefined, types: Map<string, TreeNode['type']>): PinnedItem[] {
  return (pinned ?? []).flatMap((path) => {
    const type = types.get(path)
    return type ? [{ path, type }] : []
  })
}

/** The vault's pinned notes and folders, in pin order. */
export async function listPinned(client: TinkerClient): Promise<PinnedItem[]> {
  const { tree, pinned } = await client.listTree()
  return pinnedItems(pinned, indexTree(tree ?? []))
}

/**
 * Pins or unpins `itemPath`. Pinning needs the note or folder to exist; unpinning
 * also accepts a stale pin whose item is gone. Throws {@link PinError} for a
 * request that can't be done, and the client's own errors for a failed request.
 */
export async function setPin(client: TinkerClient, itemPath: string, pinned: boolean): Promise<PinResult> {
  const path = normalizeVaultPath(itemPath)
  if (!path) throw new PinError('Give the path of a note or folder')
  const { tree, pinned: current = [] } = await client.listTree()
  const types = indexTree(tree ?? [])
  const isPinned = current.includes(path)
  if (!types.has(path) && !(isPinned && !pinned)) throw new PinError(`No note or folder at "${path}"`)
  if (isPinned === pinned) return { path, pinned, changed: false, list: pinnedItems(current, types) }
  const { pinned: next } = await client.setPinned(path, pinned)
  return { path, pinned, changed: true, list: pinnedItems(next, types) }
}

/** `pinned <path>` / `<path> was already pinned`, followed by the pinned list. */
export function formatPin(r: PinResult): string {
  const head = r.changed
    ? `${r.pinned ? 'pinned' : 'unpinned'} ${r.path}`
    : `${r.path} ${r.pinned ? 'was already pinned' : 'was not pinned'}`
  return `${head}\n${formatPinnedList(r.list)}`
}

/** One pinned item per line (folders end in `/`), or a line saying there are none. */
export function formatPinnedList(items: PinnedItem[]): string {
  if (items.length === 0) return 'No pinned notes or folders.'
  return `Pinned:\n${items.map((i) => `- ${i.path}${i.type === 'folder' ? '/' : ''}`).join('\n')}`
}
