import Link from 'next/link'
import { getBlogUserBaseDir, getPaginatedEntries } from '@/lib/blog'

interface Props {
  searchParams: Promise<{ page?: string }>
}

export default async function BlogPage({ searchParams }: Props) {
  const { page: pageParam } = await searchParams
  const page = parseInt(pageParam ?? '1', 10)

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
        <div className="flex justify-end gap-4 text-xs text-gray-400 mb-8">
          <Link href="/editor" className="hover:text-[var(--accent)] transition-colors">
            Editor →
          </Link>
          <Link href="/login" className="hover:text-[var(--accent)] transition-colors">
            Login →
          </Link>
        </div>

        <div className="mb-8">
          <h1 className="text-3xl font-bold mb-1">Blog</h1>
          <p className="text-sm text-gray-400">Published notes</p>
        </div>

        {entries.length === 0 ? (
          <p className="text-gray-400 text-sm">No posts published yet.</p>
        ) : (
          <ul className="flex flex-col gap-4">
            {entries.map((entry) => {
              const slug = entry.page_path.replace(/\.md$/, '')
              return (
                <li key={entry.page_path} className="border-b border-[var(--border)] pb-4">
                  <Link
                    href={`/blog/${slug}`}
                    className="text-lg font-medium hover:text-[var(--accent)] transition-colors"
                  >
                    {entry.title}
                  </Link>
                  <p className="text-xs text-gray-400 mt-0.5">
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
            <span className="text-gray-400">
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

        <div className="mt-12 pt-6 border-t border-[var(--border)] flex gap-4 text-xs text-gray-400">
          <Link href="/editor" className="hover:text-[var(--accent)] transition-colors">
            Editor →
          </Link>
          <Link href="/login" className="hover:text-[var(--accent)] transition-colors">
            Login →
          </Link>
        </div>
      </div>
    </div>
  )
}
