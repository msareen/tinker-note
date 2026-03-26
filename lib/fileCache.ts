import type { FileTreeNode } from '@/types'

interface CacheEntry {
  tree: FileTreeNode[]
  builtAt: number
}

// Map userEmail to CacheEntry for per-user isolation
const caches = new Map<string, CacheEntry>()

export function getCache(userEmail: string): CacheEntry | null {
  return caches.get(userEmail) || null
}

export function setCache(userEmail: string, entry: CacheEntry): void {
  caches.set(userEmail, entry)
}

export function invalidateCache(userEmail: string): void {
  caches.delete(userEmail)
}

export function invalidateAllCaches(): void {
  caches.clear()
}
