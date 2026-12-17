import fs from 'fs/promises'
import path from 'path'
import { readUsers, getUserDataDir, resolveUserPath } from './fileSystem'

export interface ShareEntry {
  token: string
  filePath: string
  title: string
  createdAt: string
}

export interface SharesJson {
  shares: ShareEntry[]
}

function getSharesJsonPath(userBaseDir: string): string {
  return path.join(userBaseDir, '.shares.json')
}

export async function readSharesJson(userBaseDir: string): Promise<SharesJson> {
  const jsonPath = getSharesJsonPath(userBaseDir)
  try {
    const data = await fs.readFile(jsonPath, 'utf-8')
    return JSON.parse(data) as SharesJson
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { shares: [] }
    }
    throw err
  }
}

async function writeSharesJson(userBaseDir: string, data: SharesJson): Promise<void> {
  const jsonPath = getSharesJsonPath(userBaseDir)
  await fs.writeFile(jsonPath, JSON.stringify(data, null, 2), 'utf-8')
}

// ---------------------------------------------------------------------------
// .shared/ — the declassified plaintext copy a share link serves
// ---------------------------------------------------------------------------
//
// Same reasoning as .published/ in lib/blog.ts: the client already has the
// decrypted plaintext open when it shares a note, and posts it here rather
// than the server ever reading the live (possibly encrypted) vault file.

function sharedDir(userBaseDir: string): string {
  return path.join(userBaseDir, '.shared')
}

async function writeSharedCopy(userBaseDir: string, filePath: string, content: string): Promise<void> {
  const absPath = resolveUserPath(filePath, sharedDir(userBaseDir))
  await fs.mkdir(path.dirname(absPath), { recursive: true })
  await fs.writeFile(absPath, content, 'utf-8')
}

async function deleteSharedCopy(userBaseDir: string, filePath: string): Promise<void> {
  const absPath = resolveUserPath(filePath, sharedDir(userBaseDir))
  await fs.unlink(absPath).catch((err) => {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  })
}

/** Reads a shared note's raw content, or `null` if nothing was ever declassified for it. */
export async function readSharedFile(userBaseDir: string, filePath: string): Promise<string | null> {
  try {
    const absPath = resolveUserPath(filePath, sharedDir(userBaseDir))
    return await fs.readFile(absPath, 'utf-8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/**
 * Creates (or returns the existing) share token for `filePath`, always
 * (re)writing the `.shared/` plaintext copy from `content` — the same
 * function re-declassifies an edited note on save
 * (`hooks/useEditor.ts`), so the file write must never be skipped just
 * because the token already existed.
 */
export async function createShare(
  filePath: string,
  title: string,
  userBaseDir: string,
  content: string,
): Promise<ShareEntry> {
  const sharesJson = await readSharesJson(userBaseDir)
  const existing = sharesJson.shares.find((s) => s.filePath === filePath)
  const entry: ShareEntry = existing ?? {
    token: crypto.randomUUID(),
    filePath,
    title,
    createdAt: new Date().toISOString(),
  }
  if (!existing) {
    sharesJson.shares.push(entry)
    await writeSharesJson(userBaseDir, sharesJson)
  }
  await writeSharedCopy(userBaseDir, filePath, content)
  return entry
}

export async function revokeShare(token: string, userBaseDir: string): Promise<void> {
  const sharesJson = await readSharesJson(userBaseDir)
  const entry = sharesJson.shares.find((s) => s.token === token)
  sharesJson.shares = sharesJson.shares.filter((s) => s.token !== token)
  await writeSharesJson(userBaseDir, sharesJson)
  if (entry) await deleteSharedCopy(userBaseDir, entry.filePath)
}

/**
 * A note was deleted: its link stops working and the copy behind it goes. Without this, a deleted
 * note stayed readable by anyone with its link, with nothing left in the app to revoke it from.
 */
export async function revokeSharesForPath(filePath: string, userBaseDir: string): Promise<number> {
  const sharesJson = await readSharesJson(userBaseDir)
  const gone = sharesJson.shares.filter((s) => s.filePath === filePath)
  if (gone.length === 0) return 0
  sharesJson.shares = sharesJson.shares.filter((s) => s.filePath !== filePath)
  await writeSharesJson(userBaseDir, sharesJson)
  for (const s of gone) await deleteSharedCopy(userBaseDir, s.filePath)
  return gone.length
}

/**
 * A note (or a folder of notes) was renamed or moved: its link follows it, with the same token, so
 * later saves keep refreshing the public copy and the note's menu still shows it as shared.
 */
export async function moveSharesForPath(oldPath: string, newPath: string, userBaseDir: string): Promise<number> {
  const sharesJson = await readSharesJson(userBaseDir)
  const moved: [string, string][] = []
  for (const s of sharesJson.shares) {
    const to = s.filePath === oldPath ? newPath : s.filePath.startsWith(`${oldPath}/`) ? newPath + s.filePath.slice(oldPath.length) : null
    if (to === null) continue
    moved.push([s.filePath, to])
    s.filePath = to
  }
  if (moved.length === 0) return 0
  await writeSharesJson(userBaseDir, sharesJson)
  for (const [from, to] of moved) {
    const content = await readSharedFile(userBaseDir, from)
    if (content === null) continue
    await writeSharedCopy(userBaseDir, to, content)
    await deleteSharedCopy(userBaseDir, from)
  }
  return moved.length
}

export async function findShareByToken(
  token: string,
  userBaseDir: string
): Promise<ShareEntry | null> {
  const sharesJson = await readSharesJson(userBaseDir)
  return sharesJson.shares.find((s) => s.token === token) ?? null
}

export async function findShareByPath(
  filePath: string,
  userBaseDir: string
): Promise<ShareEntry | null> {
  const sharesJson = await readSharesJson(userBaseDir)
  return sharesJson.shares.find((s) => s.filePath === filePath) ?? null
}

/** Searches all approved user vaults for a share token. Returns the entry and its vault dir, or null. */
export async function findShareAcrossVaults(
  token: string
): Promise<{ entry: ShareEntry; baseDir: string } | null> {
  const users = await readUsers()
  for (const user of users) {
    if (user.approval !== 'approved') continue
    try {
      const baseDir = await getUserDataDir(user.email)
      const entry = await findShareByToken(token, baseDir)
      if (entry) return { entry, baseDir }
    } catch { /* vault missing or unreadable — skip */ }
  }
  return null
}
