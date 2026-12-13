import { NextRequest, NextResponse } from '@/lib/http'
import { searchFiles, getUserDataDir, sanitizeErrorMessage } from '@/lib/fileSystem'
import { readVault } from '@/lib/vaultStore'
import { isEnvelope } from '@/lib/crypto/envelope'
import { decryptNoteForUser, isServerKeyConfigured } from '@/lib/serverVault'
import { requireAuth } from '@/lib/apiAuth'
import { logApi, logDebug, logError } from '@/lib/logger'
import type { SearchResponse, ErrorResponse } from '@/types/api'

/**
 * Searches all markdown files by filename and content.
 *
 * @param request - Query param `?q=<term>` specifies the search query.
 * @returns `{ results }` — see {@link SearchResponse}. Returns an empty array
 *   if `q` is blank, `409 vault-encrypted` for a zero-knowledge vault (the
 *   server cannot usefully grep ciphertext, and searching it risks echoing
 *   ciphertext fragments back in the response — the browser instead searches
 *   decrypted content locally via `lib/noteCache.ts#searchNotes`), or `500` on
 *   I/O errors. A **server-managed** vault is searched here, decrypting each
 *   note in memory.
 */
export async function GET(
  request: NextRequest,
): Promise<NextResponse<SearchResponse | ErrorResponse>> {
  const auth = await requireAuth({ allowRemoteMcp: true })
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)

    // A zero-knowledge vault can't be searched here (the browser and the CLI
    // search decrypted notes locally). A server-managed one can: the user
    // chose to let the server unlock it, so envelopes are decrypted one at a
    // time in memory, and only matching plaintext lines are returned.
    const vault = await readVault(userBaseDir)
    let decode: ((raw: string) => string | null) | undefined
    if (vault) {
      if (vault.access !== 'server-managed' || !isServerKeyConfigured()) {
        return NextResponse.json({ error: 'vault-encrypted' }, { status: 409 })
      }
      decode = (raw) => {
        if (!isEnvelope(raw)) return raw
        try {
          return decryptNoteForUser(userEmail, vault, raw)
        } catch {
          return null
        }
      }
    }

    const { searchParams } = new URL(request.url)
    const query = searchParams.get('q')

    logApi('GET', '/api/search', userEmail)
    logDebug('GET', `/api/search?q=${query || ''}`, userEmail)

    if (!query || query.trim() === '') {
      return NextResponse.json({ results: [] })
    }
    const results = await searchFiles(query.trim(), userBaseDir, decode)
    return NextResponse.json({ results })
  } catch (err: unknown) {
    logError('GET', '/api/search', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}
