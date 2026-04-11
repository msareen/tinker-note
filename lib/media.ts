import fs from 'fs/promises'
import path from 'path'

export interface MediaEntry {
  id: string
  name: string
  filename: string
  type: string
  size: number
  uploadedAt: string
}

export interface MediaJson {
  version: 1
  entries: MediaEntry[]
}

export function getMediaJsonPath(userBaseDir: string): string {
  return path.join(userBaseDir, '.media.json')
}

export function getMediaDirPath(userBaseDir: string): string {
  return path.join(userBaseDir, '.media')
}

export async function readMediaJson(userBaseDir: string): Promise<MediaJson> {
  const jsonPath = getMediaJsonPath(userBaseDir)
  try {
    const data = await fs.readFile(jsonPath, 'utf-8')
    return JSON.parse(data) as MediaJson
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { version: 1, entries: [] }
    }
    throw err
  }
}

export async function writeMediaJson(userBaseDir: string, data: MediaJson): Promise<void> {
  const jsonPath = getMediaJsonPath(userBaseDir)
  await fs.writeFile(jsonPath, JSON.stringify(data, null, 2), 'utf-8')
}

export async function addMediaEntry(userBaseDir: string, entry: MediaEntry): Promise<void> {
  // Ensure .media/ directory exists
  const mediaDir = getMediaDirPath(userBaseDir)
  await fs.mkdir(mediaDir, { recursive: true })

  const data = await readMediaJson(userBaseDir)
  data.entries.push(entry)
  await writeMediaJson(userBaseDir, data)
}

export async function deleteMediaEntry(userBaseDir: string, id: string): Promise<void> {
  const data = await readMediaJson(userBaseDir)
  const entry = data.entries.find((e) => e.id === id)

  // Remove from .media.json first
  data.entries = data.entries.filter((e) => e.id !== id)
  await writeMediaJson(userBaseDir, data)

  // Delete the actual file — ignore if already missing
  if (entry) {
    const filePath = path.join(getMediaDirPath(userBaseDir), entry.filename)
    try {
      await fs.unlink(filePath)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
  }
}

export async function renameMediaEntry(
  userBaseDir: string,
  id: string,
  newName: string
): Promise<void> {
  const data = await readMediaJson(userBaseDir)
  const entry = data.entries.find((e) => e.id === id)
  if (!entry) return
  entry.name = newName
  await writeMediaJson(userBaseDir, data)
}

/** Look up an entry by its on-disk filename (not the display name). */
export async function findMediaEntry(
  userBaseDir: string,
  filename: string
): Promise<MediaEntry | undefined> {
  const data = await readMediaJson(userBaseDir)
  return data.entries.find((e) => e.filename === filename)
}
