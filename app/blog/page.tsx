import Link from 'next/link'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getBlogUserBaseDir, getPaginatedEntries } from '@/lib/blog'
import BlogSettings from '@/components/blog/BlogSettings'
import { getCustomization } from '@/lib/customization'

interface Props {
  searchParams: Promise<{ page?: string }>
}

export default async function BlogPage({ searchParams }: Props) {
  const { page: pageParam } = await searchParams
  const page = parseInt(pageParam ?? '1', 10)
  const { blogTitle, blogSubtitle } = getCustomization()
  const session = await getServerSession(authOptions)

  let entries: Awaited<ReturnType<typeof getPaginatedEntries>>['entries'] = []
  let totalPages = 1

  try {
    const baseDir = await getBlogUserBaseDir()
    const result = await getPaginatedEntries(baseDir, page, 10)
    entries = result.entries
    totalPages = result.totalPages
  } catch {
    // If blog isn't configured, show empty state
  }

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] px-4 py-10">
      <div className="max-w-2xl mx-auto">
        <div className="mb-8 flex items-start justify-between">
          <div>
            <h1 className="text-3xl font-bold mb-1">{blogTitle}</h1>
            <p className="text-sm text-[var(--icon-muted)]">{blogSubtitle}</p>
          </div>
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

        {entries.length === 0 ? (
          <p className="text-[var(--icon-muted)] text-sm">No posts published yet.</p>
        ) : (
          <ul className="flex flex-col gap-4">
            {entries.map((entry) => {
              const slug = entry.page_path.replace(/\.md$/, '').split('/').map(encodeURIComponent).join('/')
              return (
                <li key={entry.page_path} className="border-b border-[var(--border)] pb-4">
                  <Link
                    href={`/blog/${slug}`}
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
                href={`/blog?page=${page - 1}`}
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
                href={`/blog?page=${page + 1}`}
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
