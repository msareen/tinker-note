import { NextRequest, NextResponse } from 'next/server'
import { GoogleGenAI } from '@google/genai'
import { requireAuth } from '@/lib/apiAuth'
import { logApi, logError } from '@/lib/logger'
import { sanitizeErrorMessage } from '@/lib/fileSystem'
import type { TranscribeResponse, ErrorResponse } from '@/types/api'

const MODEL_NAME = 'gemini-2.5-flash'
const MAX_BYTES = 5 * 1024 * 1024
const PROMPT =
  'Transcribe this audio verbatim. Return only the transcribed text — ' +
  'no preamble, no commentary, no markdown formatting, no quotation marks.'

export async function POST(
  request: NextRequest,
): Promise<NextResponse<TranscribeResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) {
    return NextResponse.json(
      { error: 'AI feature is not configured (missing GEMINI_API_KEY)' },
      { status: 503 },
    )
  }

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
    if (audio.size > MAX_BYTES) {
      return NextResponse.json(
        { error: `audio too large (max ${MAX_BYTES} bytes)` },
        { status: 400 },
      )
    }

    const buf = Buffer.from(await audio.arrayBuffer())
    const base64 = buf.toString('base64')
    const mimeType = audio.type || 'audio/webm'

    const client = new GoogleGenAI({ apiKey })
    const response = await client.models.generateContent({
      model: MODEL_NAME,
      contents: [
        { inlineData: { mimeType, data: base64 } },
        { text: PROMPT },
      ],
      config: {
        temperature: 0.0,
        maxOutputTokens: 8192,
      },
    })

    const text = response.text?.trim() ?? ''
    // Gemini sometimes hallucinates a sentinel like "[inaudible]" or
    // "(no audio detected)" when the clip is silent. Treat those as empty.
    const NO_VOICE_RE = /^\s*[\[(]?\s*(no audio( detected)?|no speech|inaudible|silence|silent)\s*[\])]?\s*\.?\s*$/i
    if (!text || NO_VOICE_RE.test(text)) {
      return NextResponse.json({ error: 'No voice detected' }, { status: 422 })
    }

    return NextResponse.json({ text })
  } catch (err: unknown) {
    logError('POST', '/api/ai/transcribe', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err) }, { status: 500 })
  }
}
