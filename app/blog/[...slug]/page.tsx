import Link from 'next/link'
import { notFound } from 'next/navigation'
import matter from 'gray-matter'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getBlogUserBaseDir, readBlogJson } from '@/lib/blog'
import { readFile } from '@/lib/fileSystem'
import { markdownToHtml } from '@/lib/markdown'
import MermaidLoader from '@/components/MermaidLoader'
import BlogSettings from '@/components/blog/BlogSettings'
import { getCustomization } from '@/lib/customization'

interface Props {
  params: Promise<{ slug: string[] }>
}

export default async function BlogPostPage({ params }: Props) {
  const { slug } = await params
  const { blogTitle } = getCustomization()
  const session = await getServerSession(authOptions)

  // Reject path traversal
  if (slug.some((s) => s === '..' || s === '.')) {
    notFound()
  }

  // Decode each segment defensively — Next.js App Router usually provides decoded params,
  // but Turbopack may leave them encoded in some versions.
  const filePath = slug.map(decodeURIComponent).join('/') + '.md'

  let html = ''
  let title = ''
  let publishedDate = ''
  let baseDir = ''
  let entry: Awaited<ReturnType<typeof readBlogJson>>['entries'][number] | undefined

  try {
    baseDir = await getBlogUserBaseDir()
    const blogJson = await readBlogJson(baseDir)
    entry = blogJson.entries.find((e) => e.page_path === filePath)
  } catch {
    notFound()
  }

  if (!entry) notFound()

  try {
    title = entry.title
    publishedDate = entry.published_date
    const { content: rawContent } = await readFile(filePath, baseDir)
    const parsed = matter(rawContent)
    html = await markdownToHtml(parsed.content, '/api/blog/media')
  } catch {
    notFound()
  }

  const formattedDate = new Date(publishedDate).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] px-4 py-10">
      <MermaidLoader key={filePath} />
      <div className="max-w-2xl mx-auto">
        <div className="mb-6 flex items-center justify-between">
          <Link href="/blog" className="text-xs text-[var(--accent)] hover:underline">
            ← {blogTitle}
          </Link>
          <div className="flex items-center gap-2">
            <Link
              href={session ? '/editor' : '/login'}
              className="text-xs px-3 py-1.5 rounded-lg border border-[var(--border)] text-[var(--fg)] hover:bg-[var(--tab-hover)] transition-colors"
            >
              {session ? 'Editor' : 'Login'}
            </Link>
            <BlogSettings />
          </div>
        </div>

        <h1 className="text-3xl font-bold mb-2">{title}</h1>
        <p className="text-xs text-[var(--icon-muted)] mb-8">{formattedDate}</p>

        <div
          className="prose prose-invert max-w-none"
          style={{ fontSize: 'var(--blog-font-size, 16px)' }}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </div>
    </div>
  )
}
