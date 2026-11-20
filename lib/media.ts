import fs from 'fs/promises'
import path from 'path'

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

  const abs = path.join(getMediaDirPath(userBaseDir), entry.filename)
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
