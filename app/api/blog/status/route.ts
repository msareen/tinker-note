import { NextResponse } from 'next/server'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir } from '@/lib/fileSystem'
import { getPublishedPaths } from '@/lib/blog'
import type { BlogStatusResponse, ErrorResponse } from '@/types/api'

export async function GET(): Promise<NextResponse<BlogStatusResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  try {
    const userBaseDir = await getUserDataDir(userEmail)
    const publishedPaths = await getPublishedPaths(userBaseDir)
    return NextResponse.json({ publishedPaths })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
