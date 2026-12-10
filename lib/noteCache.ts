/**
 * noteCache.ts — IndexedDB helpers for the offline sync layer.
 *
 * Uses the shared DB from lib/db.ts (same `tinker-note-docs` database, version 2).
 *
 * ## Stores
 * notes — bulk cache of all notes; key: `path`
 * meta  — sync state (piOnline, lastSync); key: `key`
 *
 * ## How it fits in
 * - useSyncLoop writes to `notes` during pull/push cycles
 * - useEditor calls upsertNoteOnEdit on every keystroke
 * - useEditor calls updateNoteOnSave after a successful save
 * - useOpenFile falls back to `notes` when docCache misses and the Pi is unreachable
 * - useFileTree falls back to buildTreeFromNotes when the API is unreachable
 * - OfflineIndicator reads SyncMeta to display connection state
 */

import { openDB } from '@/lib/db'
import { isEnvelope } from '@/lib/crypto/envelope'
import { decryptNote, encryptNote, isUnlocked } from '@/lib/crypto/keyring'
import { renameRecordId } from '@/lib/crypto/recordIds'
import type { FileTreeNode, SearchResult, SearchMatch } from '@/types'
import { searchableText } from '@/lib/fileTypes'

const NOTES_STORE = 'notes'
const META_STORE = 'meta'

export interface CachedNote {
  path: string
  mtime: number      // authoritative mtime for sync decisions
  content: string    // raw markdown
  syncedAt: number   // unix seconds of last successful push/pull with server
  dirty: boolean     // true = has local edits not yet confirmed pushed to server
}

export interface SyncMeta {
  key: 'lastSync'
  manifestFetchedAt: number  // unix seconds of last manifest fetch attempt
  piOnline: boolean
  /** Last sync error message (cleared on success). */
  lastError?: string
  /** Denormalized count of pending offline mutations (queue + dirty notes). */
  pendingMutations?: number
}

// ─── notes store ─────────────────────────────────────────────────────────────

/**
 * Reads a note and, if its `content` is an encrypted envelope, decrypts it
 * before returning. Fails safe on a locked vault or a corrupt/tampered
 * envelope: logs and returns `undefined` (a cache miss) rather than
 * surfacing ciphertext or throwing through this function's several callers.
 */
export async function getNote(path: string): Promise<CachedNote | undefined> {
  try {
    const db = await openDB()
    const note = await new Promise<CachedNote | undefined>((resolve, reject) => {
      const req = db.transaction(NOTES_STORE, 'readonly').objectStore(NOTES_STORE).get(path)
      req.onsuccess = () => resolve(req.result as CachedNote | undefined)
      req.onerror = () => reject(req.error)
    })
    if (!note) return undefined
    if (!isEnvelope(note.content)) return note
    const content = await decryptNote(note.content, path)
    return { ...note, content }
  } catch (err) {
    // Deliberate fail-safe, not a bug — see lib/docCache.ts#getDoc's identical
    // catch. console.warn so Next's dev overlay doesn't render a handled,
    // self-healing cache miss as an uncaught crash.
    console.warn('[noteCache] getNote: cached envelope undecryptable, treating as cache miss:', err)
    return undefined
  }
}

/**
 * Writes a note, encrypting `content` first whenever the vault is unlocked —
 * see `lib/docCache.ts#putDoc`'s doc comment for why this symmetry with
 * `getNote` matters (a read-modify-write through the decrypting getter and
 * this setter must never launder ciphertext back into plaintext at rest).
 */
export async function putNote(note: CachedNote): Promise<void> {
  try {
    const content =
      isUnlocked() && !isEnvelope(note.content) ? await encryptNote(note.content, note.path) : note.content
    const db = await openDB()
    await new Promise<void>((resolve, reject) => {
      const req = db.transaction(NOTES_STORE, 'readwrite').objectStore(NOTES_STORE).put({ ...note, content })
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error)
    })
  } catch (err) {
    console.error('[noteCache] putNote error:', err)
  }
}

/**
 * Returns every cached note **without decrypting**. Used by
 * `buildTreeFromNotes` (path/mtime only, never touches `content`) and by
 * `searchNotes` below, which decrypts one note at a time as it scans rather
 * than paying for every note's decryption up front just to build a tree.
 */
export async function getAllNotes(): Promise<CachedNote[]> {
  try {
    const db = await openDB()
    return await new Promise((resolve, reject) => {
      const req = db.transaction(NOTES_STORE, 'readonly').objectStore(NOTES_STORE).getAll()
      req.onsuccess = () => resolve(req.result as CachedNote[])
      req.onerror = () => reject(req.error)
    })
  } catch (err) {
    console.error('[noteCache] getAllNotes error:', err)
    return []
  }
}

/**
 * Empties the notes cache. Used when a vault is encrypted or decrypted in
 * place: every cached note is then in the wrong form (plaintext at rest after
 * enabling encryption, undecryptable ciphertext after disabling it), and the
 * next sync re-pulls everything in the right one. Callers must have verified
 * nothing is `dirty` first — this discards unsynced edits.
 */
export async function clearAllNotes(): Promise<void> {
  try {
    const db = await openDB()
    await new Promise<void>((resolve, reject) => {
      const req = db.transaction(NOTES_STORE, 'readwrite').objectStore(NOTES_STORE).clear()
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error)
    })
  } catch (err) {
    console.error('[noteCache] clearAllNotes error:', err)
  }
}

export async function deleteNote(path: string): Promise<void> {
  try {
    const db = await openDB()
    await new Promise<void>((resolve, reject) => {
      const req = db.transaction(NOTES_STORE, 'readwrite').objectStore(NOTES_STORE).delete(path)
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error)
    })
  } catch (err) {
    console.error('[noteCache] deleteNote error:', err)
  }
}

/**
 * Called on every edit keystroke from useEditor.
 * Upserts the note with dirty: true and the current localMtime.
 * Does not overwrite a lower mtime — local edits always advance the clock.
 */
export async function upsertNoteOnEdit(path: string, content: string): Promise<void> {
  try {
    const existing = await getNote(path)
    const now = Math.floor(Date.now() / 1000)
    await putNote({
      path,
      mtime: now,
      content,
      syncedAt: existing?.syncedAt ?? 0,
      dirty: true,
    })
  } catch (err) {
    console.error('[noteCache] upsertNoteOnEdit error:', err)
  }
}

/**
 * Called after a successful save to the server from useEditor.
 * Marks the note as clean and updates mtime to the server-returned value.
 */
export async function updateNoteOnSave(path: string, serverMtime: number): Promise<void> {
  try {
    const existing = await getNote(path)
    if (!existing) return
    await putNote({
      ...existing,
      mtime: serverMtime,
      syncedAt: serverMtime,
      dirty: false,
    })
  } catch (err) {
    console.error('[noteCache] updateNoteOnSave error:', err)
  }
}

// ─── meta store ──────────────────────────────────────────────────────────────

export async function getSyncMeta(): Promise<SyncMeta | undefined> {
  try {
    const db = await openDB()
    return await new Promise((resolve, reject) => {
      const req = db.transaction(META_STORE, 'readonly').objectStore(META_STORE).get('lastSync')
      req.onsuccess = () => resolve(req.result as SyncMeta | undefined)
      req.onerror = () => reject(req.error)
    })
  } catch (err) {
    console.error('[noteCache] getSyncMeta error:', err)
    return undefined
  }
}

export async function putSyncMeta(meta: SyncMeta): Promise<void> {
  try {
    const db = await openDB()
    await new Promise<void>((resolve, reject) => {
      const req = db.transaction(META_STORE, 'readwrite').objectStore(META_STORE).put(meta)
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error)
    })
  } catch (err) {
    console.error('[noteCache] putSyncMeta error:', err)
  }
}

// ─── Search ──────────────────────────────────────────────────────────────────

/**
 * Full-text + filename search over the locally cached notes, mirroring the
 * matching logic of searchFiles() in lib/fileSystem.ts (used server-side by
 * the CLI's `search` command). Runs entirely against IndexedDB — no network
 * request — since useSyncLoop already keeps `notes` current with the server.
 */
export async function searchNotes(query: string): Promise<SearchResult[]> {
  const notes = await getAllNotes()
  const lowerQuery = query.toLowerCase()
  const results: SearchResult[] = []

  for (const note of notes) {
    // Decrypt one note at a time as the scan proceeds, rather than up front
    // for the whole vault — most searches match a small fraction of notes,
    // and this keeps a huge vault's search cost proportional to what's
    // actually being scanned. A note that fails to decrypt (locked vault,
    // corruption) is skipped rather than aborting the whole search.
    let content = note.content
    if (isEnvelope(content)) {
      try {
        content = await decryptNote(content, note.path)
      } catch (err) {
        console.warn(`[noteCache] searchNotes: failed to decrypt ${note.path}, skipping:`, err)
        continue
      }
    }

    const lines = searchableText(note.path, content).split('\n')
    const matches: SearchMatch[] = []

    lines.forEach((line, i) => {
      if (line.toLowerCase().includes(lowerQuery)) {
        matches.push({ line: i + 1, text: line.trim() })
      }
    })

    const name = note.path.split('/').pop() ?? note.path
    if (name.toLowerCase().includes(lowerQuery) && matches.length === 0) {
      matches.push({ line: 0, text: note.path })
    }

    if (matches.length > 0) {
      results.push({ path: note.path, matches })
    }
  }

  return results
}

// ─── Tree reconstruction ──────────────────────────────────────────────────────

/**
 * Builds a nested FileTreeNode[] from a flat list of CachedNotes.
 * Used by useFileTree to render the sidebar when the Pi is unreachable.
 * Folders are inferred from path segments; sort order mirrors buildFileTree()
 * on the server (folders first, then files, both alphabetical).
 */
export function buildTreeFromNotes(notes: CachedNote[]): FileTreeNode[] {
  const root: FileTreeNode[] = []
  // maps folder path → its children array (root mapped by '')
  const folderChildren = new Map<string, FileTreeNode[]>()
  folderChildren.set('', root)

  for (const note of notes) {
    const parts = note.path.split('/')

    // Ensure every parent folder node exists before adding the file
    for (let depth = 1; depth < parts.length; depth++) {
      const folderPath = parts.slice(0, depth).join('/')
      if (!folderChildren.has(folderPath)) {
        const parentPath = parts.slice(0, depth - 1).join('/')
        const children: FileTreeNode[] = []
        const folderNode: FileTreeNode = {
          name: parts[depth - 1],
          type: 'folder',
          path: folderPath,
          children,
        }
        folderChildren.get(parentPath)!.push(folderNode)
        folderChildren.set(folderPath, children)
      }
    }

    // Add the file to its direct parent folder
    const parentPath = parts.slice(0, -1).join('/')
    folderChildren.get(parentPath)!.push({
      name: parts[parts.length - 1],
      type: 'file',
      path: note.path,
      mtime: note.mtime,
    })
  }

  function sortNodes(nodes: FileTreeNode[]): void {
    nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'folder' ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    for (const node of nodes) {
      if (node.children) sortNodes(node.children)
    }
  }

  sortNodes(root)
  return root
}
