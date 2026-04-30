import { GoogleGenAI } from '@google/genai'

const MODEL_NAME = 'gemini-2.5-flash'
export const TRANSCRIBE_MAX_BYTES = 5 * 1024 * 1024

const PROMPT =
  'Transcribe this audio verbatim. Return only the transcribed text — ' +
  'no preamble, no commentary, no markdown formatting, no quotation marks.'

const NO_VOICE_RE =
  /^\s*[\[(]?\s*(no audio( detected)?|no speech|inaudible|silence|silent)\s*[\])]?\s*\.?\s*$/i

export class TranscribeConfigError extends Error {}

export async function transcribeBlob(
  buf: Buffer,
  mimeType: string,
): Promise<string | null> {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) {
    throw new TranscribeConfigError('AI feature is not configured (missing GEMINI_API_KEY)')
  }

  const client = new GoogleGenAI({ apiKey })
  const response = await client.models.generateContent({
    model: MODEL_NAME,
    contents: [
      { inlineData: { mimeType: mimeType || 'audio/webm', data: buf.toString('base64') } },
      { text: PROMPT },
    ],
    config: { temperature: 0.0, maxOutputTokens: 8192 },
  })

  const text = response.text?.trim() ?? ''
  if (!text || NO_VOICE_RE.test(text)) return null
  return text
}
