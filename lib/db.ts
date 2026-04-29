/**
 * Shared IndexedDB connection for tinker-note-docs.
 *
 * Single source of truth for DB name, version, and store creation.
 * Both docCache and noteCache import openDB from here so the upgrade
 * path runs exactly once, in one place.
 *
 * Stores:
 *   documents (v1) — conflict-detection cache for open tabs (docCache.ts)
 *   notes     (v2) — bulk offline cache for the sync loop (noteCache.ts)
 *   meta      (v2) — sync state (piOnline, lastSync) (noteCache.ts)
 *   mutations (v3) — offline FIFO queue for create/delete/rename (mutationQueue.ts)
 */

const DB_NAME = 'tinker-note-docs'
const DB_VERSION = 3

let dbPromise: Promise<IDBDatabase> | null = null

export function openDB(): Promise<IDBDatabase> {
  if (typeof window === 'undefined') return Promise.reject(new Error('SSR'))
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('documents')) {
        db.createObjectStore('documents', { keyPath: 'path' })
      }
      if (!db.objectStoreNames.contains('notes')) {
        db.createObjectStore('notes', { keyPath: 'path' })
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' })
      }
      if (!db.objectStoreNames.contains('mutations')) {
        db.createObjectStore('mutations', { keyPath: 'id', autoIncrement: true })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => {
      dbPromise = null
      reject(req.error)
    }
  })
  return dbPromise
}
