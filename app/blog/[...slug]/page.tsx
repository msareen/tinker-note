import Link from 'next/link'
import { notFound } from 'next/navigation'
import matter from 'gray-matter'
import { getBlogUserBaseDir, readBlogJson } from '@/lib/blog'
import { readFile } from '@/lib/fileSystem'
import { markdownToHtml } from '@/lib/markdown'

interface Props {
  params: Promise<{ slug: string[] }>
}

export default async function BlogPostPage({ params }: Props) {
  const { slug } = await params

  // Reject path traversal
  if (slug.some((s) => s === '..' || s === '.')) {
    notFound()
  }

  const filePath = slug.join('/') + '.md'

  let html = ''
  let title = ''
  let publishedDate = ''

  try {
    const baseDir = await getBlogUserBaseDir()
    const blogJson = await readBlogJson(baseDir)
    const entry = blogJson.entries.find((e) => e.page_path === filePath)
    if (!entry) notFound()

    title = entry.title
    publishedDate = entry.published_date

    const { content: rawContent } = await readFile(filePath, baseDir)
    const parsed = matter(rawContent)
    html = await markdownToHtml(parsed.content)
  } catch (err: unknown) {
    if (
      err instanceof Error &&
      (err.message.includes('notFound') || err.message.includes('ENOENT'))
    ) {
      notFound()
    }
    notFound()
  }

  const formattedDate = new Date(publishedDate).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] px-4 py-10">
      <div className="max-w-2xl mx-auto">
        <div className="flex justify-between items-center mb-6">
          <Link href="/blog" className="text-xs text-[var(--accent)] hover:underline">
            ← Blog
          </Link>
          <div className="flex gap-4 text-xs text-gray-400">
            <Link href="/editor" className="hover:text-[var(--accent)] transition-colors">
              Editor →
            </Link>
            <Link href="/login" className="hover:text-[var(--accent)] transition-colors">
              Login →
            </Link>
          </div>
        </div>

        <h1 className="text-3xl font-bold mb-2">{title}</h1>
        <p className="text-xs text-gray-400 mb-8">{formattedDate}</p>

        <div
          className="prose prose-invert max-w-none"
          dangerouslySetInnerHTML={{ __html: html }}
        />

        <div className="mt-12 pt-6 border-t border-[var(--border)] flex gap-4 text-xs text-gray-400">
          <Link href="/blog" className="hover:text-[var(--accent)] transition-colors">
            ← All posts
          </Link>
          <Link href="/login" className="hover:text-[var(--accent)] transition-colors">
            Editor (login required) →
          </Link>
        </div>
      </div>
    </div>
  )
}
