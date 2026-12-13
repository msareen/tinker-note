import fs from 'fs/promises'
import path from 'path'
import { resolveInternalPath, resolveUserPath, isSafeStoredName, isValidUserPath } from './fileSystem'

export interface RecycleEntry {
  id: string
  fileName: string
  fileRecycleName: string
  fileLocation: string
  deletedAt: string
  size: number
}

export interface RecycleJson {
  version: 1
  entries: RecycleEntry[]
}

const RECYCLE_DIR = '.recycle'
const RECYCLE_JSON = '.recycle.json'

export function getRecycleDirPath(userBaseDir: string): string {
  return path.join(userBaseDir, RECYCLE_DIR)
}

export function getRecycleJsonPath(userBaseDir: string): string {
  return path.join(userBaseDir, RECYCLE_DIR, RECYCLE_JSON)
}

/**
 * `.recycle.json` is a file a signed-in user can influence (before S-01 was
 * fixed they could write it outright), so every name in it is untrusted input:
 * `fileRecycleName` and `fileName` must be bare names (no separators, no dot
 * segments, no drive letters) and `fileLocation` a plain relative folder path.
 * An entry that fails is dropped, not repaired — silently sanitising would hide
 * tampering — and the drop is logged.
 */
export function parseRecycleIndex(raw: unknown): { data: RecycleJson; dropped: number } {
  const list = raw && typeof raw === 'object' && Array.isArray((raw as { entries?: unknown }).entries)
    ? ((raw as { entries: unknown[] }).entries)
    : []
  const entries: RecycleEntry[] = []
  let dropped = 0
  for (const item of list) {
    const e = item as Partial<RecycleEntry> | null
    if (
      e && typeof e === 'object' &&
      typeof e.id === 'string' && e.id.length > 0 && e.id.length <= 200 &&
      isSafeStoredName(e.fileName) &&
      isSafeStoredName(e.fileRecycleName) &&
      typeof e.fileLocation === 'string' && isValidUserPath(e.fileLocation) &&
      typeof e.deletedAt === 'string' &&
      typeof e.size === 'number' && Number.isFinite(e.size)
    ) {
      entries.push(e as RecycleEntry)
    } else {
      dropped++
    }
  }
  return { data: { version: 1, entries }, dropped }
}

/** Absolute path of a recycled file, confined to the recycle directory. */
function recycledFilePath(userBaseDir: string, fileRecycleName: string): string {
  return resolveInternalPath(fileRecycleName, getRecycleDirPath(userBaseDir))
}

export async function readRecycleJson(userBaseDir: string): Promise<RecycleJson> {
  const jsonPath = getRecycleJsonPath(userBaseDir)
  try {
    const text = await fs.readFile(jsonPath, 'utf-8')
    const { data, dropped } = parseRecycleIndex(JSON.parse(text))
    if (dropped > 0) {
      console.warn(`[recycle] dropped ${dropped} invalid entr${dropped === 1 ? 'y' : 'ies'} from ${jsonPath}`)
      // Keep one copy of the original for forensics; never overwrite it.
      await fs.writeFile(`${jsonPath}.rejected`, text, { encoding: 'utf-8', flag: 'wx' }).catch(() => {})
    }
    return data
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { version: 1, entries: [] }
    }
    throw err
  }
}

export async function writeRecycleJson(userBaseDir: string, data: RecycleJson): Promise<void> {
  const dir = getRecycleDirPath(userBaseDir)
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(getRecycleJsonPath(userBaseDir), JSON.stringify(data, null, 2), 'utf-8')
}

function splitExt(name: string): { stem: string; ext: string } {
  const idx = name.lastIndexOf('.')
  if (idx <= 0) return { stem: name, ext: '' }
  return { stem: name.slice(0, idx), ext: name.slice(idx) }
}

export async function recycleFile(relPath: string, userBaseDir: string): Promise<RecycleEntry> {
  const absSrc = resolveUserPath(relPath, userBaseDir)
  const stat = await fs.stat(absSrc)

  const fileName = path.basename(relPath)
  const dirRel = path.dirname(relPath)
  const fileLocation = dirRel === '.' ? '' : dirRel

  const id = crypto.randomUUID()
  const { stem, ext } = splitExt(fileName)
  const fileRecycleName = `${stem}__${id}${ext}`

  const recycleDir = getRecycleDirPath(userBaseDir)
  await fs.mkdir(recycleDir, { recursive: true })
  const absDest = path.join(recycleDir, fileRecycleName)
  await fs.rename(absSrc, absDest)

  const entry: RecycleEntry = {
    id,
    fileName,
    fileRecycleName,
    fileLocation,
    deletedAt: new Date().toISOString(),
    size: stat.size,
  }

  const data = await readRecycleJson(userBaseDir)
  data.entries.unshift(entry)
  await writeRecycleJson(userBaseDir, data)
  return entry
}

export class RecycleConflictError extends Error {
  constructor(public destPath: string) {
    super(`Destination already exists: ${destPath}`)
    this.name = 'RecycleConflictError'
  }
}

export class RecycleNotFoundError extends Error {
  constructor(id: string) {
    super(`Recycle entry not found: ${id}`)
    this.name = 'RecycleNotFoundError'
  }
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p)
    return true
  } catch {
    return false
  }
}

async function nextAvailableName(folderRel: string, fileName: string, userBaseDir: string): Promise<string> {
  const { stem, ext } = splitExt(fileName)
  let n = 1
  while (true) {
    const candidate = `${stem} (restored ${n})${ext}`
    const rel = folderRel ? `${folderRel}/${candidate}` : candidate
    const abs = resolveUserPath(rel, userBaseDir)
    if (!(await pathExists(abs))) return rel
    n++
    if (n > 999) throw new Error('Could not find a free filename for restore')
  }
}

export async function restoreEntry(
  id: string,
  userBaseDir: string,
  conflict: 'fail' | 'rename' = 'rename'
): Promise<{ restoredPath: string }> {
  const data = await readRecycleJson(userBaseDir)
  const idx = data.entries.findIndex((e) => e.id === id)
  if (idx === -1) throw new RecycleNotFoundError(id)
  const entry = data.entries[idx]

  const folderRel = entry.fileLocation
  if (folderRel) {
    const folderAbs = resolveUserPath(folderRel, userBaseDir)
    await fs.mkdir(folderAbs, { recursive: true })
  }

  let destRel = folderRel ? `${folderRel}/${entry.fileName}` : entry.fileName
  const destAbs = resolveUserPath(destRel, userBaseDir)

  if (await pathExists(destAbs)) {
    if (conflict === 'fail') throw new RecycleConflictError(destRel)
    destRel = await nextAvailableName(folderRel, entry.fileName, userBaseDir)
  }

  const finalAbs = resolveUserPath(destRel, userBaseDir)
  const srcAbs = recycledFilePath(userBaseDir, entry.fileRecycleName)
  await fs.rename(srcAbs, finalAbs)

  data.entries.splice(idx, 1)
  await writeRecycleJson(userBaseDir, data)
  return { restoredPath: destRel }
}

export async function purgeEntry(id: string, userBaseDir: string): Promise<void> {
  const data = await readRecycleJson(userBaseDir)
  const idx = data.entries.findIndex((e) => e.id === id)
  if (idx === -1) throw new RecycleNotFoundError(id)
  const entry = data.entries[idx]
  const abs = recycledFilePath(userBaseDir, entry.fileRecycleName)
  try {
    await fs.unlink(abs)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  data.entries.splice(idx, 1)
  await writeRecycleJson(userBaseDir, data)
}

export async function purgeAll(userBaseDir: string): Promise<void> {
  const data = await readRecycleJson(userBaseDir)
  for (const entry of data.entries) {
    const abs = recycledFilePath(userBaseDir, entry.fileRecycleName)
    try {
      await fs.unlink(abs)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
  }
  await writeRecycleJson(userBaseDir, { version: 1, entries: [] })
}

/**
 * Reads a recycled note's raw file content. Used by encryption enrollment and
 * "Disable encryption", which convert the bin's notes like any other — a
 * deleted note is still plaintext on disk, with no expiry, unless converted.
 *
 * @throws {@link RecycleNotFoundError} if there is no entry with `id`.
 */
export async function readRecycleContent(
  id: string,
  userBaseDir: string,
): Promise<{ entry: RecycleEntry; content: string }> {
  const data = await readRecycleJson(userBaseDir)
  const entry = data.entries.find((e) => e.id === id)
  if (!entry) throw new RecycleNotFoundError(id)
  const abs = recycledFilePath(userBaseDir, entry.fileRecycleName)
  try {
    return { entry, content: await fs.readFile(abs, 'utf-8') }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new RecycleNotFoundError(id)
    throw err
  }
}

/**
 * Replaces a recycled note's content in place (temp file + rename, so a crash
 * never leaves a half-written note), keeping the entry's `size` accurate.
 * The file's name and mtime are untouched by design: the name is what restore
 * uses, and the mtime is when the note was deleted.
 *
 * @throws {@link RecycleNotFoundError} if there is no entry with `id`.
 */
export async function writeRecycleContent(id: string, content: string, userBaseDir: string): Promise<void> {
  const data = await readRecycleJson(userBaseDir)
  const entry = data.entries.find((e) => e.id === id)
  if (!entry) throw new RecycleNotFoundError(id)

  const abs = recycledFilePath(userBaseDir, entry.fileRecycleName)
  const previous = await fs.stat(abs)
  const tmp = `${abs}.${process.pid}.${Date.now()}.tmp`
  try {
    await fs.writeFile(tmp, content, 'utf-8')
    await fs.utimes(tmp, previous.atime, previous.mtime)
    await fs.rename(tmp, abs)
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {})
    throw err
  }

  entry.size = Buffer.byteLength(content, 'utf-8')
  await writeRecycleJson(userBaseDir, data)
}

export async function listEntries(userBaseDir: string): Promise<RecycleEntry[]> {
  const data = await readRecycleJson(userBaseDir)
  return [...data.entries].sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : -1))
}
