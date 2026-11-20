import { NextRequest, NextResponse } from 'next/server'
import { GEMINI_MODEL, createGeminiClient, temperatureFor, thinkingConfig } from '@/lib/geminiConfig'
import { requireAuth } from '@/lib/apiAuth'
import { logApi, logError } from '@/lib/logger'
import { sanitizeErrorMessage } from '@/lib/fileSystem'
import type { AiTransformRequest, AiTransformResponse, ErrorResponse } from '@/types/api'

const PRESET_PROMPTS: Record<string, string> = {
  generate_filename:
    'Generate a concise, descriptive filename for this note. ' +
    'Return ONLY 2-5 lowercase words separated by hyphens. No file extension. ' +
    'No punctuation, no explanation, no markdown — just the filename itself. ' +
    'Examples of good output: my-project-plan, meeting-notes-q3, chocolate-cake-recipe',
  proofread:
    'Fix grammar, spelling, punctuation, and clarity. Preserve all markdown formatting, ' +
    'headings, lists, code blocks, and links exactly. Do not add, remove, or reorder content. ' +
    'Return only the corrected markdown, nothing else.',
  format_and_proofread:
    'Reformat and proofread: improve structure, fix grammar, improve paragraph flow, ensure ' +
    'consistent heading levels and list formatting. Preserve all code blocks, links, and images ' +
    'exactly. Do not remove, shorten, or summarize any content. ' +
    'Return only the reformatted markdown, nothing else.',
}

const SYSTEM_INSTRUCTION =
  'You are a precise markdown editor. You receive raw markdown text and a transformation ' +
  'instruction. You return ONLY the transformed markdown — no preamble, no code fences ' +
  'wrapping the output, no commentary before or after.\n\n' +
  'PRESERVE VERBATIM (copy byte-for-byte, do not alter in any way):\n' +
  '- Image tokens of the form ![alt-text](media://filename) or ![alt-text|w:NNN](media://filename) — ' +
  'reproduce the ENTIRE token exactly, including any |w:NNN or size suffix embedded in the alt text ' +
  'and the full media:// URL. Never rewrite, clean up, or expand these.\n' +
  '- Any link or media reference whose URL starts with media:// — treat as an opaque identifier.\n' +
  '- All code blocks (fenced and indented) and inline code spans.\n' +
  '- All hyperlinks.\n\n' +
  'Only the surrounding prose and markdown structure may be changed per the user instruction.\n\n' +
  'NEVER truncate, omit, or shorten any section of content. Every paragraph, list item, heading, ' +
  'and sentence in the input must appear in the output. If the document is long, output it in full.'

export async function POST(
  request: NextRequest,
): Promise<NextResponse<AiTransformResponse | ErrorResponse>> {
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
    logApi('POST', '/api/ai/transform', userEmail)
    const { content, prompt } = (await request.json()) as AiTransformRequest

    if (!content || typeof content !== 'string') {
      return NextResponse.json({ error: 'content is required' }, { status: 400 })
    }
    if (content.length > 50_000) {
      return NextResponse.json(
        { error: 'content too large (max 50,000 characters)' },
        { status: 400 },
      )
    }
    if (!prompt || typeof prompt !== 'string') {
      return NextResponse.json({ error: 'prompt is required' }, { status: 400 })
    }

    const promptText =
      PRESET_PROMPTS[prompt] ??
      `${prompt.trim()}\n\nReturn only the transformed markdown, nothing else.`

    const client = createGeminiClient(apiKey)
    const response = await client.models.generateContent({
      model: GEMINI_MODEL,
      contents: `${promptText}\n\n---\n\n${content}`,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
        ...temperatureFor(GEMINI_MODEL, 0.2),
        ...thinkingConfig(GEMINI_MODEL),
        maxOutputTokens: 65536,
      },
    })

    const result = response.text?.trim() ?? ''
    if (!result) {
      return NextResponse.json({ error: 'AI returned an empty response' }, { status: 502 })
    }

    return NextResponse.json({ result })
  } catch (err: unknown) {
    logError('POST', '/api/ai/transform', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err) }, { status: 500 })
  }
}
