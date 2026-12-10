import BlogSettings from '@/components/blog/BlogSettings'
import type { DiscoverCard, DiscoverFeedEntry } from './types'


export default function DiscoverPage({
  signedIn,
  cards,
  feed,
}: {
  signedIn: boolean
  cards: DiscoverCard[]
  feed: DiscoverFeedEntry[]
}) {
  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] px-4 py-10">
      <div className="max-w-3xl mx-auto">
        <div className="mb-8 flex items-start justify-between">
          <div>
            <h1 className="text-3xl font-bold mb-1">Discover</h1>
            <p className="text-sm text-[var(--icon-muted)]">Published blogs</p>
          </div>
          <div className="flex items-center gap-2">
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

        {cards.length === 0 ? (
          <p className="text-[var(--icon-muted)] text-sm">No blogs published yet.</p>
        ) : (
          <>
            <div className="flex flex-wrap gap-3 mb-10">
              {cards.map((card) => (
                <a
                  key={card.blogSlug}
                  href={`/blog/${card.blogSlug}`}
                  className="flex flex-col gap-1 px-4 py-3 rounded-xl border border-[var(--border)] hover:border-[var(--accent)] hover:bg-[var(--tab-hover)] transition-colors min-w-[140px]"
                >
                  <span className="font-semibold text-sm">{card.displayName}</span>
                  <span className="text-xs text-[var(--icon-muted)]">
                    {card.postCount} {card.postCount === 1 ? 'post' : 'posts'}
                  </span>
                </a>
              ))}
            </div>

            {feed.length > 0 && (
              <>
                <h2 className="text-sm font-semibold text-[var(--icon-muted)] uppercase tracking-wide mb-4">
                  Latest Posts
                </h2>
                <ul className="flex flex-col gap-3">
                  {feed.map((entry) => {
                    const slug = entry.pagePath
                      .replace(/\.md$/, '')
                      .split('/')
                      .map(encodeURIComponent)
                      .join('/')
                    return (
                      <li
                        key={`${entry.blogSlug}:${entry.pagePath}`}
                        className="flex items-baseline gap-3 border-b border-[var(--border)] pb-3"
                      >
                        <a
                          href={`/blog/${entry.blogSlug}`}
                          className="shrink-0 text-xs px-2 py-0.5 rounded-full border border-[var(--border)] text-[var(--icon-muted)] hover:text-[var(--accent)] transition-colors"
                        >
                          {entry.displayName}
                        </a>
                        <a
                          href={`/blog/${entry.blogSlug}/${slug}`}
                          className="flex-1 text-sm hover:text-[var(--accent)] transition-colors"
                        >
                          {entry.title}
                        </a>
                        <span className="shrink-0 text-xs text-[var(--icon-muted)]">
                          {new Date(entry.publishedDate).toLocaleDateString(undefined, {
                            month: 'short',
                            day: 'numeric',
                          })}
                        </span>
                      </li>
                    )
                  })}
                </ul>
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}
