import { NextResponse } from '@/lib/http'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir, sanitizeErrorMessage } from '@/lib/fileSystem'
import { getPublishedPaths } from '@/lib/blog'
import type { BlogStatusResponse, ErrorResponse } from '@/types/api'

export async function GET(): Promise<NextResponse<BlogStatusResponse | ErrorResponse>> {
  const auth = await requireAuth({ allowRemoteMcp: true })
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    const publishedPaths = await getPublishedPaths(userBaseDir)
    return NextResponse.json({ publishedPaths })
  } catch (err) {
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}
