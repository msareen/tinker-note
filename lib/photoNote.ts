import fs from 'fs/promises'
import path from 'path'
import convert from 'heic-convert'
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
 */
export async function saveMediaFile(
  userBaseDir: string,
  file: File,
): Promise<MediaEntry> {
  const mediaDir = getMediaDirPath(userBaseDir)
  await fs.mkdir(mediaDir, { recursive: true })

  const id = crypto.randomUUID()
  let fileBuffer = Buffer.from(await file.arrayBuffer())
  let mimeType = file.type
  let origName = file.name || 'file'

  const isHeicFile = isHeic(file.type, file.name)
  if (isHeicFile) {
    const jpegBuffer = await convert({ buffer: fileBuffer, format: 'JPEG', quality: 0.85 })
    fileBuffer = Buffer.from(jpegBuffer)
    mimeType = 'image/jpeg'
    origName = origName.replace(/\.(heic|heif)$/i, '.jpg')
  }

  const origExt = isHeicFile ? '.jpg' : path.extname(file.name).toLowerCase()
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
  }
  await addMediaEntry(userBaseDir, entry)
  return entry
}
