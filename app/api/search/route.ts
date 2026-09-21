import { NextRequest, NextResponse } from 'next/server'
import { searchFiles, getUserDataDir, sanitizeErrorMessage } from '@/lib/fileSystem'
import { readVault } from '@/lib/vaultStore'
import { requireAuth } from '@/lib/apiAuth'
import { logApi, logError } from '@/lib/logger'
import type { SearchResponse, ErrorResponse } from '@/types/api'

/**
 * Searches all markdown files by filename and content.
 *
 * @param request - Query param `?q=<term>` specifies the search query.
 * @returns `{ results }` — see {@link SearchResponse}. Returns an empty array
 *   if `q` is blank, `409 vault-encrypted` once this account has a vault (the
 *   server cannot usefully grep ciphertext, and searching it risks echoing
 *   ciphertext fragments back in the response — the browser never calls this
 *   route for that reason, and instead searches decrypted content locally
 *   via `lib/noteCache.ts#searchNotes`), or `500` on I/O errors.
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

    if (await readVault(userBaseDir)) {
      return NextResponse.json({ error: 'vault-encrypted' }, { status: 409 })
    }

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
