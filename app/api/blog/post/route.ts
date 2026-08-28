import { NextRequest, NextResponse } from 'next/server'
import matter from 'gray-matter'
import { getBlogUserBaseDirBySlug, readBlogJson } from '@/lib/blog'
import { readFile, sanitizeErrorMessage, FileNotFoundError } from '@/lib/fileSystem'
import { markdownToHtml } from '@/lib/markdown'
import type { BlogPostResponse, ErrorResponse } from '@/types/api'

export async function GET(
  request: NextRequest,
): Promise<NextResponse<BlogPostResponse | ErrorResponse>> {
  const blogSlug = request.nextUrl.searchParams.get('blogSlug')
  if (!blogSlug) return NextResponse.json({ error: 'blogSlug is required' }, { status: 400 })

  try {
    const filePath = request.nextUrl.searchParams.get('path')
    if (!filePath) {
      return NextResponse.json({ error: 'path required' }, { status: 400 })
    }

    // Reject path traversal attempts
    if (filePath.includes('..')) {
      return NextResponse.json({ error: 'Invalid path' }, { status: 400 })
    }

    const baseDir = await getBlogUserBaseDirBySlug(blogSlug)
    const blogJson = await readBlogJson(baseDir)
    const entry = blogJson.entries.find((e) => e.page_path === filePath)
    if (!entry) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
    }

    const { content: rawContent } = await readFile(filePath, baseDir)
    const parsed = matter(rawContent)
    const html = await markdownToHtml(parsed.content, `/api/blog/media?blogSlug=${encodeURIComponent(blogSlug)}`)

    return NextResponse.json({
      html,
      title: entry.title,
      publishedDate: entry.published_date,
    })
  } catch (err) {
    // A post listed in .blog.json whose file has since been deleted: still
    // "not found", not a server fault.
    if (err instanceof FileNotFoundError) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
    }
    return NextResponse.json({ error: sanitizeErrorMessage(err) }, { status: 500 })
  }
}
