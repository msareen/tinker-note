import { GoogleGenAI } from '@google/genai'

const MODEL_NAME = 'gemini-2.5-flash'
export const TRANSCRIBE_IMAGE_MAX_BYTES = 15 * 1024 * 1024

const PROMPT =
  'Look at this image. If it contains legible text (handwriting, printed text, a whiteboard, ' +
  'a screenshot, a sign, a document, etc.), transcribe that text verbatim, preserving line breaks ' +
  'and structure where meaningful. If there is no legible text, write one concise sentence ' +
  'describing what the image shows instead. Return only the transcription or description — ' +
  'no preamble, no commentary, no markdown formatting, no quotation marks.'

export class TranscribeConfigError extends Error {}

export async function transcribeImage(buf: Buffer, mimeType: string): Promise<string | null> {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) {
    throw new TranscribeConfigError('AI feature is not configured (missing GEMINI_API_KEY)')
  }

  const client = new GoogleGenAI({ apiKey })
  const response = await client.models.generateContent({
    model: MODEL_NAME,
    contents: [
      { inlineData: { mimeType: mimeType || 'image/jpeg', data: buf.toString('base64') } },
      { text: PROMPT },
    ],
    config: { temperature: 0.0, maxOutputTokens: 2048 },
  })

  const text = response.text?.trim() ?? ''
  return text || null
}
