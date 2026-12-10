import fs from 'fs/promises'
import path from 'path'
import { isNotePath } from '@/lib/fileTypes'

export const RECENTS_LIMIT = 5
export const RECENTS_INPUT_LIMIT = 50

const APP_STATE_FILE = '.app-state.json'

export interface AppState {
  recents: string[]
  ordering: Record<string, string[]>
  /**
   * True once this account has explicitly declined the vault-creation prompt
   * (`components/vault/UnlockGate.tsx`'s "Not now"). Per-account, not
   * per-browser, so the choice doesn't re-prompt on a different device. Has
   * no effect once `.vault.json` exists — encryption is opt-in, but not
   * reversible once created (see `AGENTS.md`'s "Disable encryption" gap).
   */
  vaultEncryptionSkipped: boolean
  /**
   * Whether this account allows the remote MCP endpoint (`/mcp`, run by
   * `tinkernote mcp --http`). Off by default. Only honoured while the account's
   * vault is server-managed or absent — a zero-knowledge vault is never served
   * remotely, whatever this says (`lib/remoteMcp.ts`).
   */
  remoteMcpEnabled: boolean
}

const DEFAULT_APP_STATE: AppState = {
  recents: [],
  ordering: {},
  vaultEncryptionSkipped: false,
  remoteMcpEnabled: false,
}

function appStatePath(baseDir: string): string {
  return path.join(baseDir, APP_STATE_FILE)
}

export function isValidRecentPath(itemPath: string, baseDir: string): boolean {
  if (!itemPath) return false
  if (itemPath !== itemPath.trim()) return false
  if (path.isAbsolute(itemPath)) return false
  if (itemPath.includes('\\') || itemPath.includes('\0')) return false
  if (!isNotePath(itemPath)) return false

  const parts = itemPath.split('/')
  if (parts.some((part) => part === '' || part === '..' || part.startsWith('.'))) {
    return false
  }

  try {
    const resolved = path.resolve(baseDir, itemPath)
    if (!resolved.startsWith(baseDir + path.sep) && resolved !== baseDir) return false
    return true
  } catch {
    return false
  }
}

function normalizeRecents(paths: unknown, baseDir: string): string[] {
  if (!Array.isArray(paths)) return []

  const seen = new Set<string>()
  const recents: string[] = []

  for (const value of paths) {
    if (typeof value !== 'string') continue
    const itemPath = value.trim()
    if (!isValidRecentPath(itemPath, baseDir)) continue
    if (seen.has(itemPath)) continue
    seen.add(itemPath)
    recents.push(itemPath)
    if (recents.length >= RECENTS_LIMIT) break
  }

  return recents
}

export function normalizeOrdering(ordering: unknown): Record<string, string[]> {
  if (!ordering || typeof ordering !== 'object' || Array.isArray(ordering)) return {}

  const normalized: Record<string, string[]> = {}
  for (const [key, value] of Object.entries(ordering)) {
    if (typeof key !== 'string' || !Array.isArray(value)) continue
    normalized[key] = value.filter((entry): entry is string => typeof entry === 'string')
  }
  return normalized
}

export async function readAppState(baseDir: string): Promise<AppState> {
  let raw: string
  try {
    raw = await fs.readFile(appStatePath(baseDir), 'utf-8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ...DEFAULT_APP_STATE }
    throw err
  }

  // A concurrent/interrupted write can momentarily leave the file empty. Treat
  // empty or unparseable content as "no state yet" rather than throwing a 500.
  if (raw.trim() === '') return { ...DEFAULT_APP_STATE }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ...DEFAULT_APP_STATE }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ...DEFAULT_APP_STATE }
  }

  return {
    recents: normalizeRecents((parsed as Partial<AppState>).recents, baseDir),
    ordering: normalizeOrdering((parsed as Partial<AppState>).ordering),
    vaultEncryptionSkipped: (parsed as Partial<AppState>).vaultEncryptionSkipped === true,
    remoteMcpEnabled: (parsed as Partial<AppState>).remoteMcpEnabled === true,
  }
}

export async function writeAppState(baseDir: string, state: AppState): Promise<void> {
  const next: AppState = {
    recents: normalizeRecents(state.recents, baseDir),
    ordering: normalizeOrdering(state.ordering),
    vaultEncryptionSkipped: state.vaultEncryptionSkipped === true,
    remoteMcpEnabled: state.remoteMcpEnabled === true,
  }
  // Write to a unique temp file then atomically rename into place, so a
  // concurrent reader never observes a half-written/empty file.
  const target = appStatePath(baseDir)
  const tmp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`
  try {
    await fs.writeFile(tmp, JSON.stringify(next, null, 2), 'utf-8')
    await fs.rename(tmp, target)
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {})
    throw err
  }
}

export async function setRecents(baseDir: string, recents: string[]): Promise<string[]> {
  const state = await readAppState(baseDir)
  state.recents = normalizeRecents(recents, baseDir)
  await writeAppState(baseDir, state)
  return state.recents
}

export async function setOrdering(
  baseDir: string,
  ordering: Record<string, string[]>,
): Promise<void> {
  const state = await readAppState(baseDir)
  state.ordering = normalizeOrdering(ordering)
  await writeAppState(baseDir, state)
}

export async function setVaultEncryptionSkipped(baseDir: string, skipped: boolean): Promise<boolean> {
  const state = await readAppState(baseDir)
  state.vaultEncryptionSkipped = skipped === true
  await writeAppState(baseDir, state)
  return state.vaultEncryptionSkipped
}

export async function setRemoteMcpEnabled(baseDir: string, enabled: boolean): Promise<boolean> {
  const state = await readAppState(baseDir)
  state.remoteMcpEnabled = enabled === true
  await writeAppState(baseDir, state)
  return state.remoteMcpEnabled
}

export async function renameRecentPath(
  baseDir: string,
  oldPath: string,
  newPath: string,
): Promise<void> {
  const state = await readAppState(baseDir)
  const recents = state.recents.map((recent) => {
    if (recent === oldPath) return newPath
    if (recent.startsWith(oldPath + '/')) return newPath + recent.slice(oldPath.length)
    return recent
  })
  await setRecents(baseDir, recents)
}

export async function removeRecentPath(baseDir: string, itemPath: string): Promise<void> {
  const state = await readAppState(baseDir)
  await setRecents(
    baseDir,
    state.recents.filter(
      (recent) => recent !== itemPath && !recent.startsWith(itemPath + '/'),
    ),
  )
}
