import fs from 'fs/promises'
import path from 'path'
import { resolveSafePath } from './fileSystem'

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

export async function readRecycleJson(userBaseDir: string): Promise<RecycleJson> {
  const jsonPath = getRecycleJsonPath(userBaseDir)
  try {
    const data = await fs.readFile(jsonPath, 'utf-8')
    return JSON.parse(data) as RecycleJson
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
  const absSrc = resolveSafePath(relPath, userBaseDir)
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
    const abs = resolveSafePath(rel, userBaseDir)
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
    const folderAbs = resolveSafePath(folderRel, userBaseDir)
    await fs.mkdir(folderAbs, { recursive: true })
  }

  let destRel = folderRel ? `${folderRel}/${entry.fileName}` : entry.fileName
  const destAbs = resolveSafePath(destRel, userBaseDir)

  if (await pathExists(destAbs)) {
    if (conflict === 'fail') throw new RecycleConflictError(destRel)
    destRel = await nextAvailableName(folderRel, entry.fileName, userBaseDir)
  }

  const finalAbs = resolveSafePath(destRel, userBaseDir)
  const srcAbs = path.join(getRecycleDirPath(userBaseDir), entry.fileRecycleName)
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
  const abs = path.join(getRecycleDirPath(userBaseDir), entry.fileRecycleName)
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
    const abs = path.join(getRecycleDirPath(userBaseDir), entry.fileRecycleName)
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
  const abs = path.join(getRecycleDirPath(userBaseDir), entry.fileRecycleName)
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

  const abs = path.join(getRecycleDirPath(userBaseDir), entry.fileRecycleName)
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
