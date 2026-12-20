/**
 * The recycle bin, shared by the CLI (`trash ls|show|restore|rm|empty`) and the
 * MCP server (`list_deleted`, `read_deleted`, `restore_deleted`,
 * `purge_deleted`, `empty_recycle_bin`). Deleting a note (`rm`, `delete_note`,
 * the app) moves it here; the app's Recycle Bin offers restore, delete forever
 * and empty, and this adds reading a deleted note (decrypted when the vault is
 * encrypted) so an agent can check it before restoring.
 *
 * An entry is named by its id, a unique start of its id (at least 4
 * characters; listings show 8), or the path it was deleted from. A path
 * deleted more than once means its newest deletion, except for a permanent
 * delete, which then asks for the id.
 */
import { TinkerApiError, type RecycleEntryResult, type TinkerClient } from './api.js'
import { normalizeVaultPath } from './order.js'
import type { VaultSession } from './vault.js'

export class RecycleError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RecycleError'
  }
}

export const REMOTE_PURGE_REFUSED =
  'Deleting from the recycle bin for good is not available through remote MCP, because it cannot be undone. Use the app, the CLI (`tinkernote trash rm` / `tinkernote trash empty`) or the local MCP server.'

/** A recycle bin entry as the CLI and MCP report it. */
export interface DeletedNote {
  id: string
  /** The vault path it was deleted from (where restore puts it back). */
  path: string
  deletedAt: string
  size: number
}

function toDeleted(e: RecycleEntryResult): DeletedNote {
  return {
    id: e.id,
    path: e.fileLocation ? `${e.fileLocation}/${e.fileName}` : e.fileName,
    deletedAt: e.deletedAt,
    size: e.size,
  }
}

/** The recycle bin, newest deletion first. */
export async function listDeleted(client: TinkerClient): Promise<DeletedNote[]> {
  const { entries } = await client.recycleList()
  return (entries ?? []).map(toDeleted).sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : a.deletedAt > b.deletedAt ? -1 : 0))
}

/**
 * Finds the entry `ref` names in `notes` (newest first). Throws a
 * {@link RecycleError} when nothing matches, a short id matches several, or (with
 * `unique`) a path was deleted more than once.
 */
export function findDeleted(notes: DeletedNote[], ref: string, opts: { unique?: boolean } = {}): DeletedNote {
  const want = ref.trim()
  if (!want) throw new RecycleError('Name the deleted note by its id or the path it was deleted from.')
  const byId = notes.find((n) => n.id === want)
  if (byId) return byId
  const byPath = notes.filter((n) => n.path === normalizeVaultPath(want))
  if (byPath.length > 0) {
    if (opts.unique && byPath.length > 1) {
      throw new RecycleError(
        `${byPath[0].path} was deleted ${byPath.length} times; name the one you mean by its id:\n` +
          byPath.map((n) => `  ${row(n)}`).join('\n'),
      )
    }
    return byPath[0]
  }
  if (want.length >= 4) {
    const byPrefix = notes.filter((n) => n.id.startsWith(want))
    if (byPrefix.length === 1) return byPrefix[0]
    if (byPrefix.length > 1) {
      throw new RecycleError(`"${want}" matches ${byPrefix.length} deleted notes; give more of the id:\n` + byPrefix.map((n) => `  ${row(n)}`).join('\n'))
    }
  }
  throw new RecycleError(`Nothing in the recycle bin matches "${want}". List it with \`trash ls\` / \`list_deleted\`.`)
}

async function resolve(client: TinkerClient, ref: string, opts: { unique?: boolean } = {}): Promise<DeletedNote> {
  return findDeleted(await listDeleted(client), ref, opts)
}

/** Turns the server's 404 for an entry that vanished between listing and acting (another client emptied the bin) into a {@link RecycleError}. */
async function gone<T>(note: DeletedNote, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof TinkerApiError && err.status === 404) {
      throw new RecycleError(`${note.path} (${note.id.slice(0, 8)}) is no longer in the recycle bin.`)
    }
    throw err
  }
}

/** A deleted note's content, decrypted if the vault is encrypted. */
export async function readDeleted(session: VaultSession, ref: string): Promise<DeletedNote & { content: string }> {
  const note = await resolve(session.client, ref)
  const { content } = await gone(note, () => session.client.recycleRead(note.id))
  return { ...note, content: await session.decryptIfNeeded(content ?? '') }
}

export interface RestoreResult {
  id: string
  /** Where it was deleted from. */
  path: string
  /** Where it is now: `path`, or `name (restored N).md` beside it when `path` was taken. */
  restoredPath: string
}

/** Puts a deleted note back where it was deleted from; a taken path gets a `(restored N)` name, as in the app. */
export async function restoreDeleted(client: TinkerClient, ref: string): Promise<RestoreResult> {
  const note = await resolve(client, ref)
  const { restoredPath } = await gone(note, () => client.recycleRestore(note.id, 'rename'))
  return { id: note.id, path: note.path, restoredPath: restoredPath ?? note.path }
}

/** Deletes one note from the recycle bin for good. */
export async function purgeDeleted(client: TinkerClient, ref: string): Promise<DeletedNote> {
  const note = await resolve(client, ref, { unique: true })
  await gone(note, () => client.recyclePurge(note.id))
  return note
}

/** Empties the recycle bin; returns what was in it. An empty bin is left alone. */
export async function emptyRecycleBin(client: TinkerClient): Promise<{ deleted: DeletedNote[] }> {
  const deleted = await listDeleted(client)
  if (deleted.length > 0) await client.recycleEmpty()
  return { deleted }
}

// --- output shared by the CLI and the MCP tools (parity: same text in both) ---

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function when(iso: string): string {
  return /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(iso) ? `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC` : iso
}

function row(n: DeletedNote): string {
  return `${n.id.slice(0, 8)}  ${when(n.deletedAt)}  ${n.path}  (${size(n.size)})`
}

export function formatDeletedList(notes: DeletedNote[]): string {
  if (notes.length === 0) return 'The recycle bin is empty.'
  return [`${notes.length} in the recycle bin (newest first):`, ...notes.map((n) => `  ${row(n)}`)].join('\n')
}

export function formatRestore(r: RestoreResult): string {
  return r.restoredPath === r.path
    ? `restored ${r.path}`
    : `restored ${r.path} as ${r.restoredPath} (${r.path} is taken)`
}

export function formatPurge(n: DeletedNote): string {
  return `deleted ${n.path} (${n.id.slice(0, 8)}) from the recycle bin for good`
}

export function formatEmpty(r: { deleted: DeletedNote[] }): string {
  const n = r.deleted.length
  return n === 0 ? 'The recycle bin was already empty.' : `emptied the recycle bin: ${n} note${n === 1 ? '' : 's'} deleted for good`
}
