import { NextRequest, NextResponse } from 'next/server'
import fs from 'fs/promises'
import path from 'path'
import { requireAuth } from '@/lib/apiAuth'
import { logApi, logError } from '@/lib/logger'
import { sanitizeErrorMessage, getUserDataDir } from '@/lib/fileSystem'
import { findMediaEntry, getMediaDirPath } from '@/lib/media'
import { transcribeImage, TranscribeConfigError } from '@/lib/imageTranscribe'
import { readVault } from '@/lib/vaultStore'
import { decryptAttachmentForUser, isServerKeyConfigured } from '@/lib/serverVault'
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
    const stored = await fs.readFile(path.join(getMediaDirPath(userDir), filename))
    let buf: Buffer = stored
    if (entry.encryption) {
      // The bytes on disk are ciphertext. A server-managed vault can be
      // unlocked here (the user chose that), so decrypt in memory; a
      // zero-knowledge one can't — the Vault Key never reaches the server.
      const vault = await readVault(userDir)
      if (!vault || vault.access !== 'server-managed' || !isServerKeyConfigured()) {
        return NextResponse.json(
          { error: 'Transcription is not available for end-to-end encrypted attachments' },
          { status: 501 },
        )
      }
      buf = decryptAttachmentForUser(userEmail, vault, stored, entry.encryption, entry.id)
    }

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
