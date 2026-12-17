import { NextRequest, NextResponse } from '@/lib/http'
import { parseFrontmatter } from '@/lib/frontmatter'
import { getBlogUserBaseDirBySlug, readBlogJson, readPublishedFile } from '@/lib/blog'
import { sanitizeErrorMessage } from '@/lib/fileSystem'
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

    // Read the declassified plaintext copy, never the live vault file — for
    // an encrypted vault the latter is ciphertext. See lib/blog.ts#publishFile.
    const rawContent = await readPublishedFile(baseDir, filePath)
    if (rawContent === null) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
    }
    const parsed = parseFrontmatter(rawContent)
    const html = await markdownToHtml(parsed.content, `/api/blog/media?blogSlug=${encodeURIComponent(blogSlug)}`)

    return NextResponse.json({
      html,
      title: entry.title,
      publishedDate: entry.published_date,
    })
  } catch (err) {
    return NextResponse.json({ error: sanitizeErrorMessage(err) }, { status: 500 })
  }
}
