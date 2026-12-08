import { NextResponse } from 'next/server'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir, sanitizeErrorMessage } from '@/lib/fileSystem'
import { getManifest, type ManifestResponse } from '@/lib/manifest'
import { logApi, logError } from '@/lib/logger'
import { readVault } from '@/lib/vaultStore'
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

  let userBaseDir: string | undefined
  try {
    logApi('GET', '/api/manifest', userEmail)
    userBaseDir = await getUserDataDir(userEmail)
    const [manifest, vault] = await Promise.all([getManifest(userEmail, userBaseDir), readVault(userBaseDir)])
    return NextResponse.json({
      ...manifest,
      vault: vault ? { gen: vault.gen, access: vault.access ?? 'zero-knowledge' } : null,
    })
  } catch (err: unknown) {
    logError('GET', '/api/manifest', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}
