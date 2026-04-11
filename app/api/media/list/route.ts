import { NextResponse } from 'next/server'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir } from '@/lib/fileSystem'
import { readMediaJson } from '@/lib/media'
import type { MediaListResponse, ErrorResponse } from '@/types/api'

/**
 * GET /api/media/list
 * Returns all media entries for the authenticated user, sorted newest first.
 */
export async function GET(): Promise<NextResponse<MediaListResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  try {
    const userDir = await getUserDataDir(userEmail)
    const { entries } = await readMediaJson(userDir)

    const sorted = [...entries].sort(
      (a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime()
    )

    return NextResponse.json({ entries: sorted })
  } catch (err) {
    console.error('[media/list] error', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
