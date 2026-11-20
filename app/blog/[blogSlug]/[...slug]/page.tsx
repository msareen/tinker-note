import Link from 'next/link'
import { notFound } from 'next/navigation'
import matter from 'gray-matter'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getBlogUserBaseDirBySlug, readBlogJson, readPublishedFile } from '@/lib/blog'
import { markdownToHtml } from '@/lib/markdown'
import MermaidLoader from '@/components/MermaidLoader'
import BlogSettings from '@/components/blog/BlogSettings'
import { getCustomization } from '@/lib/customization'

interface Props {
  params: Promise<{ blogSlug: string; slug: string[] }>
}

export default async function BlogPostPage({ params }: Props) {
  const { blogSlug, slug } = await params
  const { blogTitle } = getCustomization()
  const session = await getServerSession(authOptions)

  // Reject path traversal
  if (slug.some((s) => s === '..' || s === '.')) {
    notFound()
  }

  const filePath = slug.map(decodeURIComponent).join('/') + '.md'

  let html = ''
  let title = ''
  let publishedDate = ''
  let baseDir = ''
  let entry: Awaited<ReturnType<typeof readBlogJson>>['entries'][number] | undefined

  try {
    baseDir = await getBlogUserBaseDirBySlug(blogSlug)
    const blogJson = await readBlogJson(baseDir)
    entry = blogJson.entries.find((e) => e.page_path === filePath)
  } catch {
    notFound()
  }

  if (!entry) notFound()

  try {
    title = entry.title
    publishedDate = entry.published_date
    // Read the declassified plaintext copy, never the live vault file — for
    // an encrypted vault the latter is ciphertext. See lib/blog.ts#publishFile.
    const rawContent = await readPublishedFile(baseDir, filePath)
    if (rawContent === null) {
      notFound()
    }
    const parsed = matter(rawContent)
    html = await markdownToHtml(
      parsed.content,
      `/api/blog/media?blogSlug=${encodeURIComponent(blogSlug)}`
    )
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
          <Link href={`/blog/${blogSlug}`} className="text-xs text-[var(--accent)] hover:underline">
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
