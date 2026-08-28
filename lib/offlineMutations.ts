/**
 * offlineMutations.ts — network-first wrappers around file/folder mutation
 * endpoints. On a network failure (Pi unreachable), the mutation is enqueued
 * for later replay and optimistic changes are applied to noteCache so the
 * sidebar and offline cache stay consistent.
 *
 * Returns the server response when online, or a stub `{ ok: true, queued: true }`
 * when offline. Other HTTP errors propagate as thrown Errors.
 */

import { enqueue } from '@/lib/mutationQueue'
import { getNote, putNote, deleteNote } from '@/lib/noteCache'
import { useRecentsStore } from '@/store/recentsStore'
import type { CopyItem, CopyFilesResponse } from '@/types/api'

export interface OfflineCreateResult {
  ok: true
  queued: boolean
  /** Server-returned (or echoed) content. */
  content: string
}

export interface OfflineOkResult {
  ok: true
  queued: boolean
}

function isNetworkError(err: unknown): boolean {
  // fetch() throws TypeError on network failure in browsers.
  return err instanceof TypeError
}

const nowSec = () => Math.floor(Date.now() / 1000)

export async function offlineCreateFile(
  path: string,
  content: string = '',
  placeAtTop = false,
): Promise<OfflineCreateResult> {
  try {
    const res = await fetch('/api/files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, content, placeAtTop }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.error ?? `HTTP ${res.status}`)
    }
    const data = await res.json()
    return { ok: true, queued: false, content: data.content ?? content }
  } catch (err) {
    if (!isNetworkError(err)) throw err
    const ts = nowSec()
    await enqueue({ kind: 'createFile', path, content, ts })
    await putNote({ path, content, mtime: ts, syncedAt: 0, dirty: true })
    return { ok: true, queued: true, content }
  }
}

export async function offlineDeleteFile(path: string): Promise<OfflineOkResult> {
  try {
    const res = await fetch(`/api/files?path=${encodeURIComponent(path)}`, {
      method: 'DELETE',
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.error ?? `HTTP ${res.status}`)
    }
    useRecentsStore.getState().remove(path)
    return { ok: true, queued: false }
  } catch (err) {
    if (!isNetworkError(err)) throw err
    await enqueue({ kind: 'deleteFile', path, ts: nowSec() })
    await deleteNote(path)
    useRecentsStore.getState().remove(path)
    return { ok: true, queued: true }
  }
}

export async function offlineRenameFile(
  oldPath: string,
  newPath: string,
): Promise<OfflineOkResult> {
  try {
    const res = await fetch('/api/files/rename', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ oldPath, newPath }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.error ?? `HTTP ${res.status}`)
    }
    useRecentsStore.getState().rename(oldPath, newPath)
    return { ok: true, queued: false }
  } catch (err) {
    if (!isNetworkError(err)) throw err
    await enqueue({ kind: 'rename', oldPath, newPath, ts: nowSec() })
    useRecentsStore.getState().rename(oldPath, newPath)
    // Rewrite noteCache key (file rename) and any descendants (folder rename).
    const exact = await getNote(oldPath)
    if (exact) {
      await putNote({ ...exact, path: newPath, dirty: true })
      await deleteNote(oldPath)
    } else {
      // folder rename — rewrite all descendant keys
      const { getAllNotes } = await import('@/lib/noteCache')
      const all = await getAllNotes()
      const prefix = oldPath + '/'
      for (const note of all) {
        if (note.path.startsWith(prefix)) {
          const next = newPath + '/' + note.path.slice(prefix.length)
          await putNote({ ...note, path: next, dirty: true })
          await deleteNote(note.path)
        }
      }
    }
    return { ok: true, queued: true }
  }
}

/**
 * Copies files/folders server-side. Unlike every other function in this file,
 * this does NOT enqueue for offline replay on network failure — a copy needs
 * the source file's bytes, which the client doesn't hold (rename/delete are
 * metadata-only and can be safely replayed later; copy can't be). Callers
 * must handle the rejection (e.g. show "requires an internet connection").
 */
export async function offlineCopyItems(
  items: CopyItem[],
  destFolder: string,
): Promise<CopyFilesResponse> {
  const res = await fetch('/api/files/copy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items, destFolder }),
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data.error ?? `HTTP ${res.status}`)
  }
  return res.json()
}

export async function offlineCreateFolder(
  path: string,
  placeAtTop = false,
): Promise<OfflineOkResult> {
  try {
    const res = await fetch('/api/folders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, placeAtTop }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.error ?? `HTTP ${res.status}`)
    }
    return { ok: true, queued: false }
  } catch (err) {
    if (!isNetworkError(err)) throw err
    await enqueue({ kind: 'createFolder', path, ts: nowSec() })
    // Tree is rebuilt from notes when offline, so empty folders won't render
    // until the queue replays. This is a documented limitation.
    return { ok: true, queued: true }
  }
}

export async function offlineDeleteFolder(path: string): Promise<OfflineOkResult> {
  try {
    const res = await fetch(`/api/folders?path=${encodeURIComponent(path)}`, {
      method: 'DELETE',
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.error ?? `HTTP ${res.status}`)
    }
    return { ok: true, queued: false }
  } catch (err) {
    if (!isNetworkError(err)) throw err
    await enqueue({ kind: 'deleteFolder', path, ts: nowSec() })
    return { ok: true, queued: true }
  }
}
