import fs from 'fs/promises'
import { constants as fsConstants } from 'fs'
import path from 'path'
import type { FileTreeNode, FileContent, SearchResult } from '@/types'
import { readOrdering, folderKey } from '@/lib/orderStore'

/**
 * Returns the root directory where all user vaults and the .users.json mapping reside.
 */
function getOrganizerDir(): string {
  const dir = process.env.ORGANIZER_DIR
  if (!dir) throw new Error('ORGANIZER_DIR environment variable is not set')
  return path.resolve(dir)
}

export type ApprovalState = 'pending' | 'approved' | 'rejected'

export interface UserEntry {
  telegramId?: string
  folderName: string
  displayName?: string
  telegramFirstName?: string
  registeredAt?: string
  email: string
  name?: string
  approval: ApprovalState
  blogSlug?: string
  /**
   * IDs of this user's programmatic API keys. The key records themselves
   * (public key + metadata) live in `.api-keys.json`, not here — see
   * `lib/apiKeyStore.ts`.
   */
  apiKeyIds?: string[]
}

function usersJsonPath(): string {
  return path.join(getOrganizerDir(), '.users.json')
}

export async function readUsers(): Promise<UserEntry[]> {
  let raw: string
  try {
    raw = await fs.readFile(usersJsonPath(), 'utf-8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
  const parsed = JSON.parse(raw)
  if (!Array.isArray(parsed)) {
    throw new Error(
      '.users.json is in the legacy object format. Run `bun run migrate-schema` to convert it to the array format.'
    )
  }
  return parsed as UserEntry[]
}

export async function writeUsers(users: UserEntry[]): Promise<void> {
  await fs.writeFile(usersJsonPath(), JSON.stringify(users, null, 2), 'utf-8')
}

export async function getUserByEmail(email: string): Promise<UserEntry | undefined> {
  const lc = email.toLowerCase()
  const users = await readUsers()
  return users.find((u) => u.email?.toLowerCase() === lc)
}

export async function getUserByBlogSlug(slug: string): Promise<UserEntry | null> {
  const lc = slug.toLowerCase()
  const users = await readUsers()
  return users.find((u) => u.blogSlug?.toLowerCase() === lc) ?? null
}

/**
 * Resolves a user's specific data directory based on their email.
 * Throws an error if the user vault does not exist or mapping is missing.
 */
export async function getUserDataDir(userEmail: string): Promise<string> {
  const rootDir = getOrganizerDir()

  const users = await readUsers()
  const userEntry = users.find(
    (u) => u.email?.toLowerCase() === userEmail.toLowerCase()
  )

  if (userEntry?.folderName) {
    const userPath = path.resolve(rootDir, userEntry.folderName)
    if (!userPath.startsWith(rootDir + path.sep) && userPath !== rootDir) {
      throw new Error('Invalid user folder configuration')
    }
    return userPath
  }

  throw new Error('Error, user vault does not exists.')
}

const ensuredVaultDirs = new Set<string>()

/**
 * Resolves a user's data directory and guarantees it exists on disk.
 *
 * Signup only records folderName in .users.json; users approved before vault
 * provisioning existed may have no folder. Cached per directory so the mkdir
 * runs at most once per server process.
 */
export async function ensureUserVaultDir(userEmail: string): Promise<string> {
  const dir = await getUserDataDir(userEmail)
  if (!ensuredVaultDirs.has(dir)) {
    await fs.mkdir(dir, { recursive: true })
    ensuredVaultDirs.add(dir)
  }
  return dir
}

/**
 * Sanitizes an error message before sending it to the client.
 *
 * Strips the user's baseDir prefix from Node.js filesystem error messages
 * (e.g. ENOENT paths), replacing it with "~/" so users still see a meaningful
 * relative path without leaking the server's directory structure.
 *
 * If an absolute path from any other source remains in the message, falls back
 * to a generic "Internal server error" to prevent path disclosure.
 */
export function sanitizeErrorMessage(err: unknown, baseDir?: string): string {
  if (!(err instanceof Error)) return 'Unknown error'

  let message = err.message

  if (baseDir) {
    const baseDirWithSep = baseDir + path.sep
    if (message.includes(baseDirWithSep)) {
      message = message.split(baseDirWithSep).join('~/')
    } else if (message.includes(baseDir)) {
      message = message.split(baseDir).join('~')
    }
  }

  // If any absolute path still leaks through (e.g. from an unexpected source),
  // return a generic message rather than disclosing server directory structure.
  if (/(?:^|[\s'"(])(\/[^\s'"()\n]{2,}|[A-Z]:\\[^\s'"()\n]{2,})/.test(message)) {
    return 'Internal server error'
  }

  return message
}

/**
 * Resolves a relative path within a specific base directory, preventing traversal.
 */
export function resolveSafePath(relPath: string, baseDir: string): string {
  const resolved = path.resolve(baseDir, relPath)
  // Ensure it's within baseDir (prevent traversal)
  if (!resolved.startsWith(baseDir + path.sep) && resolved !== baseDir) {
    throw new Error('Path traversal detected')
  }
  return resolved
}

export async function buildFileTree(
  dir: string,
  base: string = '',
  ordering?: Record<string, string[]>
): Promise<FileTreeNode[]> {
  const ord = ordering ?? (await readOrdering(dir))
  const entries = await fs.readdir(dir, { withFileTypes: true })
  const nodes: FileTreeNode[] = []

  for (const entry of entries) {
    // Skip hidden files/folders
    if (entry.name.startsWith('.')) continue

    const relPath = base ? `${base}/${entry.name}` : entry.name

    if (entry.isDirectory()) {
      const children = await buildFileTree(path.join(dir, entry.name), relPath, ord)
      nodes.push({
        name: entry.name,
        type: 'folder',
        path: relPath,
        children,
      })
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      const stat = await fs.stat(path.join(dir, entry.name))
      nodes.push({
        name: entry.name,
        type: 'file',
        path: relPath,
        mtime: Math.floor(stat.mtimeMs / 1000),
        size: stat.size,
      })
    }
  }

  const savedOrder = ord[folderKey(base)] ?? null
  if (savedOrder === null) {
    return nodes.sort((a, b) => a.name.localeCompare(b.name))
  }
  const orderMap = new Map(savedOrder.map((name, i) => [name, i]))
  const known = nodes
    .filter((n) => orderMap.has(n.name))
    .sort((a, b) => orderMap.get(a.name)! - orderMap.get(b.name)!)
  const unknown = nodes
    .filter((n) => !orderMap.has(n.name))
    .sort((a, b) => a.name.localeCompare(b.name))
  return [...known, ...unknown]
}

/**
 * Thrown when a requested file isn't on disk, so callers can answer `404`
 * instead of letting a raw `ENOENT` surface as a `500` — which makes "you
 * asked for something that isn't there" indistinguishable from "the server
 * broke".
 */
export class FileNotFoundError extends Error {
  constructor(path: string) {
    super(`File not found: ${path}`)
    this.name = 'FileNotFoundError'
  }
}

export async function readFile(relPath: string, baseDir: string): Promise<FileContent> {
  const absPath = resolveSafePath(relPath, baseDir)
  try {
    const [content, stat] = await Promise.all([
      fs.readFile(absPath, 'utf-8'),
      fs.stat(absPath),
    ])
    return {
      path: relPath,
      content,
      mtime: Math.floor(stat.mtimeMs / 1000),
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    // EISDIR: the path resolves to a folder, which is equally "no such note".
    if (code === 'ENOENT' || code === 'EISDIR') throw new FileNotFoundError(relPath)
    throw err
  }
}

export class FileExistsError extends Error {
  constructor(path: string) {
    super(`File already exists: ${path}`)
    this.name = 'FileExistsError'
  }
}

export async function writeFile(relPath: string, content: string, baseDir: string, overwrite = true): Promise<number> {
  const absPath = resolveSafePath(relPath, baseDir)
  if (!overwrite) {
    try {
      await fs.access(absPath)
      throw new FileExistsError(relPath)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
  }
  await fs.mkdir(path.dirname(absPath), { recursive: true })
  await fs.writeFile(absPath, content, 'utf-8')
  const stat = await fs.stat(absPath)
  return Math.floor(stat.mtimeMs / 1000)
}

export async function setFileMtime(relPath: string, baseDir: string, mtime: number): Promise<void> {
  const absPath = resolveSafePath(relPath, baseDir)
  const date = new Date(mtime * 1000)
  await fs.utimes(absPath, date, date)
}

export async function deleteFile(relPath: string, baseDir: string): Promise<void> {
  const absPath = resolveSafePath(relPath, baseDir)
  await fs.unlink(absPath)
}

export async function renameFile(oldRelPath: string, newRelPath: string, baseDir: string): Promise<void> {
  const oldAbs = resolveSafePath(oldRelPath, baseDir)
  const newAbs = resolveSafePath(newRelPath, baseDir)
  await fs.mkdir(path.dirname(newAbs), { recursive: true })
  await fs.rename(oldAbs, newAbs)
}

/**
 * Copies a single file, failing if the destination already exists.
 * Callers must resolve a free destination name via {@link findAvailableName} first.
 */
export async function copyFile(srcRelPath: string, destRelPath: string, baseDir: string): Promise<void> {
  const srcAbs = resolveSafePath(srcRelPath, baseDir)
  const destAbs = resolveSafePath(destRelPath, baseDir)
  await fs.mkdir(path.dirname(destAbs), { recursive: true })
  await fs.copyFile(srcAbs, destAbs, fsConstants.COPYFILE_EXCL)
}

/**
 * Recursively copies a folder, failing if the destination already exists.
 */
export async function copyFolder(srcRelPath: string, destRelPath: string, baseDir: string): Promise<void> {
  const srcAbs = resolveSafePath(srcRelPath, baseDir)
  const destAbs = resolveSafePath(destRelPath, baseDir)
  await fs.cp(srcAbs, destAbs, { recursive: true, errorOnExist: true })
}

/**
 * Finds a collision-free name for a copy inside `destDirRelPath`, appending
 * " copy", " copy 2", etc. after the base name (before the extension for files).
 */
export async function findAvailableName(
  destDirRelPath: string,
  name: string,
  baseDir: string,
  isFolder: boolean,
): Promise<string> {
  const ext = isFolder ? '' : path.extname(name)
  const stem = isFolder ? name : name.slice(0, name.length - ext.length)

  const exists = async (candidate: string): Promise<boolean> => {
    const relPath = destDirRelPath ? `${destDirRelPath}/${candidate}` : candidate
    try {
      await fs.access(resolveSafePath(relPath, baseDir))
      return true
    } catch {
      return false
    }
  }

  if (!(await exists(name))) return name

  let candidate = `${stem} copy${ext}`
  let n = 2
  while (await exists(candidate)) {
    candidate = `${stem} copy ${n}${ext}`
    n++
  }
  return candidate
}

export async function createFolder(relPath: string, baseDir: string): Promise<void> {
  const absPath = resolveSafePath(relPath, baseDir)
  await fs.mkdir(absPath, { recursive: true })
}

export class FolderNotEmptyError extends Error {
  constructor() {
    super('Folder is not empty')
    this.name = 'FolderNotEmptyError'
  }
}

export async function deleteFolder(relPath: string, baseDir: string): Promise<void> {
  const absPath = resolveSafePath(relPath, baseDir)
  const entries = await fs.readdir(absPath)
  if (entries.length > 0) {
    throw new FolderNotEmptyError()
  }
  await fs.rmdir(absPath)
}

export async function buildFolderTree(
  dir: string,
  base: string = ''
): Promise<FileTreeNode[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  const nodes: FileTreeNode[] = []

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    if (!entry.isDirectory()) continue

    const relPath = base ? `${base}/${entry.name}` : entry.name
    const children = await buildFolderTree(path.join(dir, entry.name), relPath)
    nodes.push({
      name: entry.name,
      type: 'folder',
      path: relPath,
      children,
    })
  }

  return nodes.sort((a, b) => a.name.localeCompare(b.name))
}

const LOCAL_USER = { email: 'local@localhost', name: 'Local User', folderName: 'local' }
let localUserCache: { email: string; name: string } | null = null

/**
 * When AUTH_DISABLED=true: ensures a local user entry exists in .users.json
 * (creating the file and/or entry if absent) and that the vault folder exists.
 * Result is cached in memory for the lifetime of the server process.
 * Auth-enabled mode never calls this — users are not added automatically.
 */
export async function bootstrapLocalUser(): Promise<{ email: string; name: string }> {
  if (localUserCache) return localUserCache

  const rootDir = getOrganizerDir()
  const users = await readUsers()

  const existing = users.find((u) => u.email?.toLowerCase() === LOCAL_USER.email)

  const folderName = existing?.folderName ?? LOCAL_USER.folderName
  const name = existing?.name ?? LOCAL_USER.name

  if (!existing) {
    users.push({
      email: LOCAL_USER.email,
      name: LOCAL_USER.name,
      folderName: LOCAL_USER.folderName,
      approval: 'approved',
    })
    await writeUsers(users)
  }

  await fs.mkdir(path.join(rootDir, folderName), { recursive: true })

  localUserCache = { email: LOCAL_USER.email, name }
  return localUserCache
}

export async function searchFiles(query: string, baseDir: string): Promise<SearchResult[]> {
  const results: SearchResult[] = []

  async function walkDir(dir: string, base: string): Promise<void> {
    const entries = await fs.readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const relPath = base ? `${base}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        await walkDir(path.join(dir, entry.name), relPath)
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        const content = await fs.readFile(path.join(dir, entry.name), 'utf-8')
        const lines = content.split('\n')
        const matches: { line: number; text: string }[] = []
        const lowerQuery = query.toLowerCase()

        lines.forEach((line, i) => {
          if (line.toLowerCase().includes(lowerQuery)) {
            matches.push({ line: i + 1, text: line.trim() })
          }
        })

        // Also match filename
        if (entry.name.toLowerCase().includes(lowerQuery) && matches.length === 0) {
          matches.push({ line: 0, text: relPath })
        }

        if (matches.length > 0) {
          results.push({ path: relPath, matches })
        }
      }
    }
  }

  await walkDir(baseDir, '')
  return results
}
