import { NextRequest, NextResponse } from 'next/server'
import { getBlogUserBaseDirBySlug, getPaginatedEntries } from '@/lib/blog'
import { sanitizeErrorMessage } from '@/lib/fileSystem'
import type { BlogListResponse, ErrorResponse } from '@/types/api'

export async function GET(
  request: NextRequest,
): Promise<NextResponse<BlogListResponse | ErrorResponse>> {
  const blogSlug = request.nextUrl.searchParams.get('blogSlug')
  if (!blogSlug) return NextResponse.json({ error: 'blogSlug is required' }, { status: 400 })

  try {
    const page = parseInt(request.nextUrl.searchParams.get('page') ?? '1', 10)
    const baseDir = await getBlogUserBaseDirBySlug(blogSlug)
    const result = await getPaginatedEntries(baseDir, page, 10)
    return NextResponse.json(result)
  } catch (err) {
    return NextResponse.json({ error: sanitizeErrorMessage(err) }, { status: 500 })
  }
}
