import { NextRequest, NextResponse } from 'next/server'
import fs from 'fs/promises'
import path from 'path'
import { requireAuth } from '@/lib/apiAuth'
import { logApi, logError } from '@/lib/logger'
import { sanitizeErrorMessage, getUserDataDir } from '@/lib/fileSystem'
import { findMediaEntry, getMediaDirPath } from '@/lib/media'
import { transcribeImage, TranscribeConfigError } from '@/lib/imageTranscribe'
import type { TranscribeImageRequest, TranscribeImageResponse, ErrorResponse } from '@/types/api'

/** Validates that a filename param is a bare name with no path separators or traversal. */
function validateFilename(filename: unknown): filename is string {
  return (
    typeof filename === 'string' &&
    filename.length > 0 &&
    !filename.includes('/') &&
    !filename.includes('\\') &&
    !filename.includes('..')
  )
}

export async function POST(
  request: NextRequest,
): Promise<NextResponse<TranscribeImageResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  try {
    logApi('POST', '/api/ai/transcribe-image', userEmail)

    const { filename } = (await request.json()) as TranscribeImageRequest
    if (!validateFilename(filename)) {
      return NextResponse.json({ error: 'filename is required' }, { status: 400 })
    }

    const userDir = await getUserDataDir(userEmail)
    const entry = await findMediaEntry(userDir, filename)
    if (!entry || !entry.type.startsWith('image/')) {
      return NextResponse.json({ error: 'Image not found' }, { status: 404 })
    }
    if (entry.encryption) {
      // The bytes on disk are ciphertext — this route reads the file
      // directly and has no way to decrypt it (that would need the Vault
      // Key, which never reaches the server). A known gap rather than a
      // silent failure: transcription of encrypted attachments isn't
      // supported yet — it would need the client to decrypt and POST the
      // plaintext bytes instead of a filename, which this phase didn't build.
      // See AGENTS.md's zero-knowledge design notes, "End-to-end encryption".
      return NextResponse.json(
        { error: 'Transcription is not yet supported for encrypted attachments' },
        { status: 501 },
      )
    }

    const buf = await fs.readFile(path.join(getMediaDirPath(userDir), filename))
    const text = await transcribeImage(buf, entry.type)

    return NextResponse.json({ text })
  } catch (err: unknown) {
    if (err instanceof TranscribeConfigError) {
      return NextResponse.json({ error: err.message }, { status: 503 })
    }
    logError('POST', '/api/ai/transcribe-image', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err) }, { status: 500 })
  }
}
