import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir } from '@/lib/fileSystem'
import { logAudit } from '@/lib/audit'
import { saveMediaFile } from '@/lib/photoNote'
import type { MediaUploadResponse, ErrorResponse } from '@/types/api'

const ALLOWED_MIME_PREFIXES = ['image/', 'audio/', 'video/']
const HEIC_MIME_TYPES = new Set(['image/heic', 'image/heif'])
const MAX_SIZE_BYTES = 100 * 1024 * 1024 // 100 MB

function isHeic(mimeType: string, filename: string): boolean {
  return HEIC_MIME_TYPES.has(mimeType) || /\.(heic|heif)$/i.test(filename)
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

  const isHeicFile = isHeic(file.type, file.name)
  if (!isHeicFile && !ALLOWED_MIME_PREFIXES.some((prefix) => file.type.startsWith(prefix))) {
    return NextResponse.json(
      { error: 'Only image, audio, and video files are allowed' },
      { status: 400 }
    )
  }

  if (file.size > MAX_SIZE_BYTES) {
    return NextResponse.json({ error: 'File exceeds 100 MB limit' }, { status: 413 })
  }

  try {
    const userDir = await getUserDataDir(userEmail)
    const entry = await saveMediaFile(userDir, file)
    await logAudit(userDir, 'media-upload', entry.filename)
    return NextResponse.json({ ok: true, entry })
  } catch (err) {
    console.error('[media/upload] error', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
