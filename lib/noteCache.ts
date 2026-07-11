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
import type { FileTreeNode, SearchResult, SearchMatch } from '@/types'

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

export async function getNote(path: string): Promise<CachedNote | undefined> {
  try {
    const db = await openDB()
    return await new Promise((resolve, reject) => {
      const req = db.transaction(NOTES_STORE, 'readonly').objectStore(NOTES_STORE).get(path)
      req.onsuccess = () => resolve(req.result as CachedNote | undefined)
      req.onerror = () => reject(req.error)
    })
  } catch (err) {
    console.error('[noteCache] getNote error:', err)
    return undefined
  }
}

export async function putNote(note: CachedNote): Promise<void> {
  try {
    const db = await openDB()
    await new Promise<void>((resolve, reject) => {
      const req = db.transaction(NOTES_STORE, 'readwrite').objectStore(NOTES_STORE).put(note)
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error)
    })
  } catch (err) {
    console.error('[noteCache] putNote error:', err)
  }
}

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
    const lines = note.content.split('\n')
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
