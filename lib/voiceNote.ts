import { GEMINI_VOICE_MODEL, createGeminiClient, temperatureFor, thinkingConfig } from '@/lib/geminiConfig'

export const TRANSCRIBE_MAX_BYTES = 5 * 1024 * 1024

const PROMPT =
  'Transcribe this audio verbatim. Return only the transcribed text — ' +
  'no preamble, no commentary, no markdown formatting, no quotation marks. ' +
  'If the audio contains no intelligible speech (silence, background noise, music), ' +
  'reply with exactly NO_SPEECH and nothing else. Never invent words that were not spoken.'

const NO_VOICE_RE =
  /^\s*[\[(]?\s*(no[_ ]audio( detected)?|no[_ ]speech|inaudible|silence|silent)\s*[\])]?\s*\.?\s*$/i

export class TranscribeConfigError extends Error {}

export async function transcribeBlob(
  buf: Buffer,
  mimeType: string,
): Promise<string | null> {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) {
    throw new TranscribeConfigError('AI feature is not configured (missing GEMINI_API_KEY)')
  }

  const client = createGeminiClient(apiKey)
  const response = await client.models.generateContent({
    model: GEMINI_VOICE_MODEL,
    contents: [
      { inlineData: { mimeType: mimeType || 'audio/webm', data: buf.toString('base64') } },
      { text: PROMPT },
    ],
    config: { ...temperatureFor(GEMINI_VOICE_MODEL, 0.0), ...thinkingConfig(GEMINI_VOICE_MODEL), maxOutputTokens: 8192 },
  })

  const text = response.text?.trim() ?? ''
  if (!text || NO_VOICE_RE.test(text)) return null
  return text
}
