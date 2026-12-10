import { Compass } from 'lucide-react'
import BlogSettings from '@/components/blog/BlogSettings'
import type { BlogEntryView } from './types'

export default function BlogListPage({
  signedIn,
  blogSlug,
  blogTitle,
  entries,
  pageNumber,
  totalPages,
}: {
  signedIn: boolean
  blogSlug: string
  blogTitle: string
  entries: BlogEntryView[]
  pageNumber: number
  totalPages: number
}) {
  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] px-4 py-10">
      <div className="max-w-2xl mx-auto">
        <div className="mb-8 flex items-start justify-between">
          <div>
            <a href="/discover" className="text-xs text-[var(--accent)] hover:underline mb-2 block">
              ← Discover
            </a>
            <h1 className="text-3xl font-bold mb-1">{blogTitle}</h1>
          </div>
          <div className="flex items-center gap-2">
            <a
              href="/discover"
              className="p-1.5 rounded-lg border border-[var(--border)] text-[var(--icon-muted)] hover:text-[var(--accent)] hover:bg-[var(--tab-hover)] transition-colors"
              title="Discover"
            >
              <Compass size={16} />
            </a>
            <a
              href={signedIn ? '/editor' : '/login'}
              className="text-xs px-3 py-1.5 rounded-lg border border-[var(--border)] text-[var(--fg)] hover:bg-[var(--tab-hover)] transition-colors"
            >
              {signedIn ? 'Editor' : 'Login'}
            </a>
            <span data-island="blog-settings">
              <BlogSettings />
            </span>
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
                  <a
                    href={`/blog/${blogSlug}/${slug}`}
                    className="text-lg font-medium hover:text-[var(--accent)] transition-colors"
                  >
                    {entry.title}
                  </a>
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
            {pageNumber > 1 && (
              <a href={`/blog/${blogSlug}?page=${pageNumber - 1}`} className="text-[var(--accent)] hover:underline">
                ← Previous
              </a>
            )}
            <span className="text-[var(--icon-muted)]">
              Page {pageNumber} of {totalPages}
            </span>
            {pageNumber < totalPages && (
              <a href={`/blog/${blogSlug}?page=${pageNumber + 1}`} className="text-[var(--accent)] hover:underline">
                Next →
              </a>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
