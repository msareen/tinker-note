import { NextRequest, NextResponse } from 'next/server'
import matter from 'gray-matter'
import { getBlogUserBaseDir, readBlogJson } from '@/lib/blog'
import { readFile } from '@/lib/fileSystem'
import { markdownToHtml } from '@/lib/markdown'
import type { BlogPostResponse, ErrorResponse } from '@/types/api'

export async function GET(
  request: NextRequest,
): Promise<NextResponse<BlogPostResponse | ErrorResponse>> {
  try {
    const filePath = request.nextUrl.searchParams.get('path')
    if (!filePath) {
      return NextResponse.json({ error: 'path required' }, { status: 400 })
    }

    // Reject path traversal attempts
    if (filePath.includes('..')) {
      return NextResponse.json({ error: 'Invalid path' }, { status: 400 })
    }

    const baseDir = await getBlogUserBaseDir()
    const blogJson = await readBlogJson(baseDir)
    const entry = blogJson.entries.find((e) => e.page_path === filePath)
    if (!entry) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
    }

    const { content: rawContent } = await readFile(filePath, baseDir)
    const parsed = matter(rawContent)
    const html = await markdownToHtml(parsed.content, '/api/blog/media')

    return NextResponse.json({
      html,
      title: entry.title,
      publishedDate: entry.published_date,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
