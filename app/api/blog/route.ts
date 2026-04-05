import { NextRequest, NextResponse } from 'next/server'
import { getBlogUserBaseDir, getPaginatedEntries } from '@/lib/blog'
import type { BlogListResponse, ErrorResponse } from '@/types/api'

export async function GET(
  request: NextRequest,
): Promise<NextResponse<BlogListResponse | ErrorResponse>> {
  try {
    const page = parseInt(request.nextUrl.searchParams.get('page') ?? '1', 10)
    const baseDir = await getBlogUserBaseDir()
    const result = await getPaginatedEntries(baseDir, page, 10)
    return NextResponse.json(result)
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
