import { NextResponse } from '@/lib/http'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir, sanitizeErrorMessage } from '@/lib/fileSystem'
import { readSharesJson } from '@/lib/shares'
import { publicShareUrl } from '@/lib/appUrl'

/**
 * GET /api/share/status → `{ sharedPaths, shares: [{ path, token, url }] }`: the notes
 * with a share link. `shares` is newer (the CLI's `shared` lists the links from
 * it; an older CLI reads `sharedPaths`). Allowed for remote MCP, like
 * `GET /api/blog/status`: it lets `write_note` tell whether a note's shared copy
 * needs refreshing. Making or revoking a link (`/api/share`) stays off the list.
 */
export async function GET(request: Request): Promise<NextResponse> {
  const auth = await requireAuth({ allowRemoteMcp: true })
  if (auth instanceof NextResponse) return auth

  try {
    const baseDir = await getUserDataDir(auth.user!.email!)
    const { shares } = await readSharesJson(baseDir)
    const sharedPaths = shares.map((s) => s.filePath)
    return NextResponse.json({ sharedPaths, shares: shares.map((s) => ({ path: s.filePath, token: s.token, url: publicShareUrl(request, s.token) })) })
  } catch (err) {
    return NextResponse.json({ error: sanitizeErrorMessage(err) }, { status: 500 })
  }
}
