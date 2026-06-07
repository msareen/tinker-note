import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getServerSession } from 'next-auth'
import { Compass } from 'lucide-react'
import { authOptions } from '@/lib/auth'
import { getBlogUserBaseDirBySlug, getPaginatedEntries, readBlogJson, formatSlug } from '@/lib/blog'
import { getUserByBlogSlug } from '@/lib/fileSystem'
import BlogSettings from '@/components/blog/BlogSettings'

interface Props {
  params: Promise<{ blogSlug: string }>
  searchParams: Promise<{ page?: string }>
}

export default async function BlogPage({ params, searchParams }: Props) {
  const { blogSlug } = await params
  const { page: pageParam } = await searchParams
  const page = parseInt(pageParam ?? '1', 10)
  const session = await getServerSession(authOptions)

  const user = await getUserByBlogSlug(blogSlug)
  if (!user) notFound()

  let entries: Awaited<ReturnType<typeof getPaginatedEntries>>['entries'] = []
  let totalPages = 1
  let blogTitle = formatSlug(blogSlug)

  try {
    const baseDir = await getBlogUserBaseDirBySlug(blogSlug)
    const blogJson = await readBlogJson(baseDir)
    blogTitle = blogJson.blogDisplayName ?? formatSlug(blogSlug)
    const result = await getPaginatedEntries(baseDir, page, 10)
    entries = result.entries
    totalPages = result.totalPages
  } catch {
    // Show empty state if blog data unreadable
  }

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] px-4 py-10">
      <div className="max-w-2xl mx-auto">
        <div className="mb-8 flex items-start justify-between">
          <div>
            <Link href="/discover" className="text-xs text-[var(--accent)] hover:underline mb-2 block">
              ← Discover
            </Link>
            <h1 className="text-3xl font-bold mb-1">{blogTitle}</h1>
          </div>
          <div className="flex items-center gap-2">
            <Link
              href="/discover"
              className="p-1.5 rounded-lg border border-[var(--border)] text-[var(--icon-muted)] hover:text-[var(--accent)] hover:bg-[var(--tab-hover)] transition-colors"
              title="Discover"
            >
              <Compass size={16} />
            </Link>
            <Link
              href={session ? '/editor' : '/login'}
              className="text-xs px-3 py-1.5 rounded-lg border border-[var(--border)] text-[var(--fg)] hover:bg-[var(--tab-hover)] transition-colors"
            >
              {session ? 'Editor' : 'Login'}
            </Link>
            <BlogSettings />
          </div>
        </div>

        {entries.length === 0 ? (
          <p className="text-[var(--icon-muted)] text-sm">No posts published yet.</p>
        ) : (
          <ul className="flex flex-col gap-4">
            {entries.map((entry) => {
              const slug = entry.page_path.replace(/\.md$/, '').split('/').map(encodeURIComponent).join('/')
              return (
                <li key={entry.page_path} className="border-b border-[var(--border)] pb-4">
                  <Link
                    href={`/blog/${blogSlug}/${slug}`}
                    className="text-lg font-medium hover:text-[var(--accent)] transition-colors"
                  >
                    {entry.title}
                  </Link>
                  <p className="text-xs text-[var(--icon-muted)] mt-0.5">
                    {new Date(entry.published_date).toLocaleDateString(undefined, {
                      year: 'numeric',
                      month: 'long',
                      day: 'numeric',
                    })}
                  </p>
                </li>
              )
            })}
          </ul>
        )}

        {totalPages > 1 && (
          <div className="flex gap-3 mt-8 text-sm">
            {page > 1 && (
              <Link
                href={`/blog/${blogSlug}?page=${page - 1}`}
                className="text-[var(--accent)] hover:underline"
              >
                ← Previous
              </Link>
            )}
            <span className="text-[var(--icon-muted)]">
              Page {page} of {totalPages}
            </span>
            {page < totalPages && (
              <Link
                href={`/blog/${blogSlug}?page=${page + 1}`}
                className="text-[var(--accent)] hover:underline"
              >
                Next →
              </Link>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
