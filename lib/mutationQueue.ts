/**
 * mutationQueue.ts — offline FIFO queue for file/folder mutations.
 *
 * The sync loop already pushes dirty note *content*. Create / delete / rename
 * (and folder ops) are different: they cannot be inferred from noteCache state
 * alone, so the UI enqueues an explicit mutation when the network is down and
 * the sync loop drains the queue when the Pi comes back online.
 *
 * Uses the shared `mutations` store from lib/db.ts (auto-increment id).
 */

import { openDB } from '@/lib/db'

const STORE = 'mutations'

export type Mutation =
  | { id?: number; kind: 'createFile';   path: string; content: string; ts: number }
  | { id?: number; kind: 'deleteFile';   path: string; ts: number }
  | { id?: number; kind: 'rename';       oldPath: string; newPath: string; ts: number }
  | { id?: number; kind: 'createFolder'; path: string; ts: number }
  | { id?: number; kind: 'deleteFolder'; path: string; ts: number }

export type StoredMutation = Mutation & { id: number }

export async function enqueue(mut: Mutation): Promise<void> {
  try {
    const db = await openDB()
    await new Promise<void>((resolve, reject) => {
      const req = db.transaction(STORE, 'readwrite').objectStore(STORE).add(mut)
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error)
    })
  } catch (err) {
    console.error('[mutationQueue] enqueue error:', err)
  }
}

export async function peekAll(): Promise<StoredMutation[]> {
  try {
    const db = await openDB()
    return await new Promise((resolve, reject) => {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).getAll()
      req.onsuccess = () => {
        const list = (req.result as StoredMutation[]).slice()
        list.sort((a, b) => a.id - b.id)
        resolve(list)
      }
      req.onerror = () => reject(req.error)
    })
  } catch (err) {
    console.error('[mutationQueue] peekAll error:', err)
    return []
  }
}

export async function remove(id: number): Promise<void> {
  try {
    const db = await openDB()
    await new Promise<void>((resolve, reject) => {
      const req = db.transaction(STORE, 'readwrite').objectStore(STORE).delete(id)
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error)
    })
  } catch (err) {
    console.error('[mutationQueue] remove error:', err)
  }
}

export async function count(): Promise<number> {
  try {
    const db = await openDB()
    return await new Promise<number>((resolve, reject) => {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).count()
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
  } catch {
    return 0
  }
}
