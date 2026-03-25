import type { FileTreeNode } from '@/types'

interface CacheEntry {
  tree: FileTreeNode[]
  builtAt: number
}

let cache: CacheEntry | null = null

export function getCache(): CacheEntry | null {
  return cache
}

export function setCache(entry: CacheEntry): void {
  cache = entry
}

export function invalidateCache(): void {
  cache = null
}
