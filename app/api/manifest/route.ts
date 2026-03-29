import { NextResponse } from 'next/server'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir } from '@/lib/fileSystem'
import { getManifest, type ManifestResponse } from '@/lib/manifest'
import { logApi, logError } from '@/lib/logger'
import type { ErrorResponse } from '@/types/api'

/**
 * Returns a flat `{ path → mtime }` manifest of all `.md` files for the
 * authenticated user. Used by the client sync loop to diff against IndexedDB
 * without fetching every note's content.
 *
 * Response is cached in-memory with a 15-second TTL per user. The cache is
 * invalidated immediately on any write through the app API.
 *
 * @returns `{ notes: { [relativePath]: { mtime } }, generatedAt }` or `500` on error.
 */
export async function GET(): Promise<NextResponse<ManifestResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  try {
    logApi('GET', '/api/manifest', userEmail)
    const userBaseDir = await getUserDataDir(userEmail)
    const manifest = await getManifest(userEmail, userBaseDir)
    return NextResponse.json(manifest)
  } catch (err: unknown) {
    logError('GET', '/api/manifest', userEmail, err)
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
