import { NextRequest, NextResponse } from 'next/server'
import { searchFiles, getUserDataDir, sanitizeErrorMessage } from '@/lib/fileSystem'
import { requireAuth } from '@/lib/apiAuth'
import { logApi, logError } from '@/lib/logger'
import type { SearchResponse, ErrorResponse } from '@/types/api'

/**
 * Searches all markdown files by filename and content.
 *
 * @param request - Query param `?q=<term>` specifies the search query.
 * @returns `{ results }` — see {@link SearchResponse}. Returns an empty array
 *   if `q` is blank, or `500` on I/O errors.
 */
export async function GET(
  request: NextRequest,
): Promise<NextResponse<SearchResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    const { searchParams } = new URL(request.url)
    const query = searchParams.get('q')

    logApi('GET', `/api/search?q=${query || ''}`, userEmail)

    if (!query || query.trim() === '') {
      return NextResponse.json({ results: [] })
    }
    const results = await searchFiles(query.trim(), userBaseDir)
    return NextResponse.json({ results })
  } catch (err: unknown) {
    logError('GET', '/api/search', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}
