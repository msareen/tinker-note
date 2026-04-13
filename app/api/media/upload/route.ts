import { NextRequest, NextResponse } from 'next/server'
import fs from 'fs/promises'
import path from 'path'
import convert from 'heic-convert'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir } from '@/lib/fileSystem'
import { addMediaEntry, getMediaDirPath } from '@/lib/media'
import type { MediaEntry, MediaUploadResponse, ErrorResponse } from '@/types/api'

const ALLOWED_MIME_PREFIXES = ['image/', 'audio/', 'video/']
const HEIC_MIME_TYPES = new Set(['image/heic', 'image/heif'])
const MAX_SIZE_BYTES = 100 * 1024 * 1024 // 100 MB

function isHeic(mimeType: string, filename: string): boolean {
  return HEIC_MIME_TYPES.has(mimeType) ||
    /\.(heic|heif)$/i.test(filename)
}

/** Map common MIME types to extensions when the original filename has none. */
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
 * POST /api/media/upload
 * Accepts multipart/form-data with a `file` field.
 * Saves to .media/${uuid}${ext} and records in .media.json.
 */
export async function POST(
  request: NextRequest
): Promise<NextResponse<MediaUploadResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let formData: FormData
  try {
    formData = await request.formData()
  } catch {
    return NextResponse.json({ error: 'Failed to parse form data' }, { status: 400 })
  }

  const file = formData.get('file')
  if (!(file instanceof File)) {
    return NextResponse.json({ error: 'Missing or invalid file field' }, { status: 400 })
  }

  // Validate MIME type (allow HEIC even if browser reports octet-stream)
  const isHeicFile = isHeic(file.type, file.name)
  if (!isHeicFile && !ALLOWED_MIME_PREFIXES.some((prefix) => file.type.startsWith(prefix))) {
    return NextResponse.json(
      { error: 'Only image, audio, and video files are allowed' },
      { status: 400 }
    )
  }

  // Validate size before reading
  if (file.size > MAX_SIZE_BYTES) {
    return NextResponse.json({ error: 'File exceeds 100 MB limit' }, { status: 413 })
  }

  try {
    const userDir = await getUserDataDir(userEmail)
    const mediaDir = getMediaDirPath(userDir)
    await fs.mkdir(mediaDir, { recursive: true })

    const id = crypto.randomUUID()
    let fileBuffer = Buffer.from(await file.arrayBuffer())
    let mimeType = file.type
    let origName = file.name

    // Convert HEIC/HEIF to JPEG on the server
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

    await addMediaEntry(userDir, entry)

    return NextResponse.json({ ok: true, entry })
  } catch (err) {
    console.error('[media/upload] error', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
