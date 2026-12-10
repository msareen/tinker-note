import fs from 'fs/promises'
import path from 'path'
import { isNotePath } from '@/lib/fileTypes'

export interface ManifestResponse {
  notes: Record<string, { mtime: number }>
  generatedAt: number
  /**
   * The vault's current key generation and mode, or `null` with no vault. Read
   * fresh on every request (never from the 15 s cache), so a tab notices on its
   * next sync that the vault changed on another device. Absent from older
   * servers.
   */
  vault?: { gen: number; access: 'zero-knowledge' | 'server-managed' } | null
}

interface CacheEntry {
  data: ManifestResponse
  builtAt: number
}

// Per-user in-memory TTL cache — same pattern as lib/fileCache.ts
const caches = new Map<string, CacheEntry>()
const TTL_MS = 15_000

async function buildManifest(baseDir: string): Promise<ManifestResponse> {
  const notes: Record<string, { mtime: number }> = {}

  async function walk(dir: string, base: string): Promise<void> {
    const entries = await fs.readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const relPath = base ? `${base}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        await walk(path.join(dir, entry.name), relPath)
      } else if (entry.isFile() && isNotePath(entry.name)) {
        const stat = await fs.stat(path.join(dir, entry.name))
        notes[relPath] = { mtime: Math.floor(stat.mtimeMs / 1000) }
      }
    }
  }

  await walk(baseDir, '')
  return { notes, generatedAt: Math.floor(Date.now() / 1000) }
}

export async function getManifest(
  userEmail: string,
  userBaseDir: string,
): Promise<ManifestResponse> {
  const cached = caches.get(userEmail)
  if (cached && Date.now() - cached.builtAt < TTL_MS) return cached.data
  const data = await buildManifest(userBaseDir)
  caches.set(userEmail, { data, builtAt: Date.now() })
  return data
}

export function invalidateManifestCache(userEmail: string): void {
  caches.delete(userEmail)
}
