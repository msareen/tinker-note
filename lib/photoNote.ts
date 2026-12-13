import fs from 'fs/promises'
import path from 'path'
import convert from 'heic-convert'
import { ownerMediaType } from '@/lib/mediaTypes'
import { addMediaEntry, getMediaDirPath, type MediaEntry } from '@/lib/media'

const HEIC_MIME_TYPES = new Set(['image/heic', 'image/heif'])

function isHeic(mimeType: string, filename: string): boolean {
  return HEIC_MIME_TYPES.has(mimeType) || /\.(heic|heif)$/i.test(filename)
}

function mimeToExt(mime: string): string {
  const map: Record<string, string> = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/gif': '.gif',
    'image/webp': '.webp',
    'image/svg+xml': '.svg',
    'audio/mpeg': '.mp3',
    'audio/ogg': '.ogg',
    'audio/wav': '.wav',
    'audio/mp4': '.m4a',
    'video/mp4': '.mp4',
    'video/webm': '.webm',
    'video/ogg': '.ogv',
  }
  return map[mime] ?? ''
}

/**
 * Persists a media file (image / audio / video) into the user's media store
 * and registers it in `.media.json`. Mirrors the behavior of
 * `POST /api/media/upload` so it can be reused by server routes (e.g. the
 * Web Share Target handler) without going back through HTTP.
 *
 * @param encryption - When the upload is already client-side encrypted
 *   ciphertext (see `lib/crypto/keyring.ts#encryptAttachmentUpload`), pass
 *   its `.media.json` metadata here. `file`'s bytes are then stored exactly
 *   as given — **HEIC transcoding is skipped**, since the server has no way
 *   to decode an encrypted attachment to convert it (this is the "HEIC
 *   conversion moves client-side or is dropped for encrypted vaults" gap
 *   noted in AGENTS.md's zero-knowledge design notes; the client is
 *   responsible for converting before encrypting if it wants to avoid
 *   uploading raw HEIC).
 * @param clientMediaId - Required alongside `encryption`: attachment
 *   ciphertext's chunks are authenticated with an AAD binding a media id
 *   (`lib/crypto/attachments.ts`), which the client necessarily chose
 *   *before* encrypting and before this function could mint its own —
 *   so for an encrypted upload, the client's id is authoritative and this
 *   function uses it instead of generating one. Ignored (and a fresh id
 *   generated as before) when `encryption` is absent, since a plaintext
 *   upload has no AAD binding to honor.
 */
export async function saveMediaFile(
  userBaseDir: string,
  file: File,
  encryption?: MediaEntry['encryption'],
  clientMediaId?: string,
): Promise<MediaEntry> {
  const mediaDir = getMediaDirPath(userBaseDir)
  await fs.mkdir(mediaDir, { recursive: true })

  const id = encryption && clientMediaId ? clientMediaId : crypto.randomUUID()
  let fileBuffer = Buffer.from(await file.arrayBuffer())
  let mimeType = file.type
  let origName = file.name || 'file'

  const isHeicFile = !encryption && isHeic(file.type, file.name)
  if (isHeicFile) {
    const jpegBuffer = await convert({ buffer: fileBuffer, format: 'JPEG', quality: 0.85 })
    fileBuffer = Buffer.from(jpegBuffer)
    mimeType = 'image/jpeg'
    origName = origName.replace(/\.(heic|heif)$/i, '.jpg')
  }

  const rawExt = isHeicFile ? '.jpg' : path.extname(file.name).toLowerCase()
  // The extension decides how the file is served (lib/mediaTypes.ts), so keep it plain.
  const origExt = /^\.[a-z0-9]{1,8}$/.test(rawExt) ? rawExt : ''
  const ext = origExt || mimeToExt(mimeType)
  const filename = `${id}${ext}`

  await fs.writeFile(path.join(mediaDir, filename), fileBuffer)

  const entry: MediaEntry = {
    id,
    name: origName,
    filename,
    type: mimeType,
    size: fileBuffer.length,
    uploadedAt: new Date().toISOString(),
    ...(encryption ? { encryption } : {}),
  }
  await addMediaEntry(userBaseDir, entry)
  return entry
}
