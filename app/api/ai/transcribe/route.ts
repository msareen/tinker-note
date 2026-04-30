import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/apiAuth'
import { logApi, logError } from '@/lib/logger'
import { sanitizeErrorMessage } from '@/lib/fileSystem'
import {
  transcribeBlob,
  TranscribeConfigError,
  TRANSCRIBE_MAX_BYTES,
} from '@/lib/voiceNote'
import type { TranscribeResponse, ErrorResponse } from '@/types/api'

export async function POST(
  request: NextRequest,
): Promise<NextResponse<TranscribeResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  try {
    logApi('POST', '/api/ai/transcribe', userEmail)

    const form = await request.formData()
    const audio = form.get('audio')
    if (!(audio instanceof Blob)) {
      return NextResponse.json({ error: 'audio field is required' }, { status: 400 })
    }
    if (audio.size === 0) {
      return NextResponse.json({ error: 'audio is empty' }, { status: 400 })
    }
    if (audio.size > TRANSCRIBE_MAX_BYTES) {
      return NextResponse.json(
        { error: `audio too large (max ${TRANSCRIBE_MAX_BYTES} bytes)` },
        { status: 400 },
      )
    }

    const buf = Buffer.from(await audio.arrayBuffer())
    const text = await transcribeBlob(buf, audio.type || 'audio/webm')
    if (!text) {
      return NextResponse.json({ error: 'No voice detected' }, { status: 422 })
    }

    return NextResponse.json({ text })
  } catch (err: unknown) {
    if (err instanceof TranscribeConfigError) {
      return NextResponse.json({ error: err.message }, { status: 503 })
    }
    logError('POST', '/api/ai/transcribe', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err) }, { status: 500 })
  }
}
