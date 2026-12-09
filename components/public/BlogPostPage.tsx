import BlogSettings from '@/components/blog/BlogSettings'

export default function BlogPostPage({
  signedIn,
  blogSlug,
  blogTitle,
  title,
  publishedDate,
  html,
}: {
  signedIn: boolean
  blogSlug: string
  blogTitle: string
  title: string
  publishedDate: string
  html: string
}) {
  const formattedDate = new Date(publishedDate).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] px-4 py-10">
      <div className="max-w-2xl mx-auto">
        <div className="mb-6 flex items-center justify-between">
          <a href={`/blog/${blogSlug}`} className="text-xs text-[var(--accent)] hover:underline">
            ← {blogTitle}
          </a>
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
