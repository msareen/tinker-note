import { NextRequest, NextResponse } from 'next/server'
import { markdownToHtml } from '@/lib/markdown'
import { requireAuth } from '@/lib/apiAuth'
import { logApi, logError } from '@/lib/logger'
import { sanitizeErrorMessage } from '@/lib/fileSystem'
import type { RenderRequest, RenderResponse, ErrorResponse } from '@/types/api'

/**
 * Renders markdown content to sanitized HTML.
 *
 * @param request - JSON body `{ content: string }` — see {@link RenderRequest}.
 * @returns `{ html: string }` — see {@link RenderResponse}. Returns `500` on error.
 */
export async function POST(
  request: NextRequest,
): Promise<NextResponse<RenderResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  try {
    logApi('POST', '/api/render', userEmail)
    const { content } = await request.json()
    const html = await markdownToHtml(content ?? '')
    return NextResponse.json({ html })
  } catch (err: unknown) {
    logError('POST', '/api/render', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err) }, { status: 500 })
  }
}
