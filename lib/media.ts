import fs from 'fs/promises'
import path from 'path'
import { resolveInternalPath, isSafeStoredName } from './fileSystem'

export interface MediaEntry {
  id: string
  name: string
  filename: string
  type: string
  size: number
  uploadedAt: string
  /**
   * Present only for an encrypted vault's upload — see
   * `lib/crypto/attachments.ts` and `lib/crypto/keyring.ts#encryptAttachmentUpload`.
   * Opaque to this module: it's just persisted and returned verbatim,
   * exactly like `wraps.password.ct` is to `lib/vaultStore.ts`.
   */
  encryption?: {
    wrappedKey: string
    noncePrefix: string
    chunkSize: number
    plaintextSize: number
    gen: number
  }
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

/**
 * `.media.json` is a file a signed-in user can influence, so every entry is
 * untrusted input: `filename` is joined into `.media/` and must be a bare name
 * (no separators, no dot segments, no drive letters). An entry that fails is
 * dropped, not repaired — silently sanitising would hide tampering — and the
 * drop is logged.
 */
export function parseMediaIndex(raw: unknown): { data: MediaJson; dropped: number } {
  const list = raw && typeof raw === 'object' && Array.isArray((raw as { entries?: unknown }).entries)
    ? ((raw as { entries: unknown[] }).entries)
    : []
  const entries: MediaEntry[] = []
  let dropped = 0
  for (const item of list) {
    const e = item as Partial<MediaEntry> | null
    if (
      e && typeof e === 'object' &&
      typeof e.id === 'string' && e.id.length > 0 && e.id.length <= 200 &&
      typeof e.name === 'string' && e.name.length <= 1000 &&
      isSafeStoredName(e.filename) &&
      typeof e.type === 'string' && e.type.length <= 200 &&
      typeof e.size === 'number' && Number.isFinite(e.size) &&
      typeof e.uploadedAt === 'string'
    ) {
      entries.push(e as MediaEntry)
    } else {
      dropped++
    }
  }
  return { data: { version: 1, entries }, dropped }
}

/** Absolute path of an attachment's bytes, confined to `.media/`. */
export function mediaFilePath(userBaseDir: string, filename: string): string {
  if (!isSafeStoredName(filename)) throw new Error('Invalid media filename')
  return resolveInternalPath(filename, getMediaDirPath(userBaseDir))
}

export async function readMediaJson(userBaseDir: string): Promise<MediaJson> {
  const jsonPath = getMediaJsonPath(userBaseDir)
  try {
    const text = await fs.readFile(jsonPath, 'utf-8')
    const { data, dropped } = parseMediaIndex(JSON.parse(text))
    if (dropped > 0) {
      console.warn(`[media] dropped ${dropped} invalid entr${dropped === 1 ? 'y' : 'ies'} from ${jsonPath}`)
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
    const filePath = mediaFilePath(userBaseDir, entry.filename)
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

/**
 * Replaces an entry's `encryption` metadata in place — used by Vault Key
 * rotation (`lib/crypto/keyring.ts#rewrapAttachmentForRotation`), which
 * rewraps an attachment's key under the new Vault Key without touching the
 * ciphertext blob at all (unlike a note, an attachment's wrapped key is
 * never part of any chunk's authenticated data — see
 * `lib/crypto/attachments.ts`'s module doc — so there is nothing here for
 * rotation to re-encrypt, only this metadata to swap).
 */
export async function updateMediaEncryption(
  userBaseDir: string,
  id: string,
  encryption: NonNullable<MediaEntry['encryption']>,
): Promise<void> {
  const data = await readMediaJson(userBaseDir)
  const entry = data.entries.find((e) => e.id === id)
  if (!entry) return
  entry.encryption = encryption
  await writeMediaJson(userBaseDir, data)
}

/**
 * Replaces an attachment's bytes **and** its `encryption` metadata in one
 * step — used by encryption enrollment (plaintext → ciphertext, with
 * metadata) and "Disable encryption" (ciphertext → plaintext, `encryption`
 * omitted so the field is removed).
 *
 * The id, filename and display name never change, because notes reference the
 * file by name (`media://<uuid>.<ext>`). The bytes are written to a temp file
 * and renamed so a crash can't leave a truncated attachment, but the file and
 * `.media.json` are two writes and cannot be atomic together: the bytes land
 * first, then the metadata. A crash between them leaves an attachment whose
 * bytes and metadata disagree, which is why the conversion pass is resumable
 * and re-checks every entry rather than trusting a cursor.
 *
 * @returns the updated entry, or `undefined` if there is no entry with `id`.
 */
export async function replaceMediaContent(
  userBaseDir: string,
  id: string,
  bytes: Buffer,
  encryption: MediaEntry['encryption'] | undefined,
): Promise<MediaEntry | undefined> {
  const data = await readMediaJson(userBaseDir)
  const entry = data.entries.find((e) => e.id === id)
  if (!entry) return undefined

  const abs = mediaFilePath(userBaseDir, entry.filename)
  const tmp = `${abs}.${process.pid}.${Date.now()}.tmp`
  try {
    await fs.writeFile(tmp, bytes)
    await fs.rename(tmp, abs)
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {})
    throw err
  }

  entry.size = bytes.length
  if (encryption) entry.encryption = encryption
  else delete entry.encryption
  await writeMediaJson(userBaseDir, data)
  return entry
}

/** Look up an entry by its on-disk filename (not the display name). */
export async function findMediaEntry(
  userBaseDir: string,
  filename: string
): Promise<MediaEntry | undefined> {
  const data = await readMediaJson(userBaseDir)
  return data.entries.find((e) => e.filename === filename)
}
