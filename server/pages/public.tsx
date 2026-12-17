import { renderToString } from 'react-dom/server'
import { parseFrontmatter } from '@/lib/frontmatter'
import { getSession } from '@/lib/auth'
import { getBlogUserBaseDirBySlug, getPaginatedEntries, readBlogJson, readPublishedFile, formatSlug } from '@/lib/blog'
import { getUserByBlogSlug, getUserDataDir, readUsers } from '@/lib/fileSystem'
import { findShareAcrossVaults, readSharedFile } from '@/lib/shares'
import { markdownToHtml } from '@/lib/markdown'
import { getCustomization } from '@/lib/customization'
import DiscoverPage from '@/components/public/DiscoverPage'
import BlogListPage from '@/components/public/BlogListPage'
import BlogPostPage from '@/components/public/BlogPostPage'
import SharePage from '@/components/public/SharePage'
import ShareGonePage from '@/components/public/ShareGonePage'
import type { DiscoverCard, DiscoverFeedEntry } from '@/components/public/types'
import { entryTags } from './assets'
import { appName, escapeHtml, headMarkup, htmlDocument } from './shell'

/**
 * The public, indexable pages: `/discover`, `/blog/<slug>[/<post>]`,
 * `/share/<token>`. Rendered to a string on the server with the same
 * presentational components the app used, plus one tiny script that wakes the
 * two interactive bits ("islands": the settings popover and Mermaid). They
 * read only `.published/` and `.shared/`, never the vault.
 */

const PUBLIC_ENTRY = 'src/public/entry.tsx'

function page(opts: { title: string; description?: string; extraHead?: string[]; body: string; status?: number }): Response {
  const tags = entryTags(PUBLIC_ENTRY)
  const html = htmlDocument({
    head: headMarkup({ title: opts.title, description: opts.description, extra: opts.extraHead }) + tags.head,
    body: `<div id="root">${opts.body}</div>`,
    scripts: tags.body,
  })
  return new Response(html, {
    status: opts.status ?? 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-cache' },
  })
}

/** What Next's `notFound()` produced: a plain 404 document. */
export function notFoundResponse(): Response {
  const body =
    '<div style="font-family:system-ui,sans-serif;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center">' +
    '<h1 style="display:inline-block;margin:0 20px 0 0;padding:0 23px 0 0;font-size:24px;font-weight:500;vertical-align:top;line-height:49px;border-right:1px solid rgba(128,128,128,.3)">404</h1>' +
    '<div style="display:inline-block"><h2 style="font-size:14px;font-weight:400;line-height:49px;margin:0">This page could not be found.</h2></div></div>'
  return new Response(
    htmlDocument({
      head: headMarkup({ title: '404: This page could not be found.' }) + '<meta name="robots" content="noindex">',
      body,
    }),
    { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } },
  )
}

export async function discoverPage(): Promise<Response> {
  const session = await getSession()
  const users = await readUsers()
  const activeUsers = users.filter((u) => u.approval === 'approved' && u.blogSlug)

  const cards: DiscoverCard[] = []
  const feed: DiscoverFeedEntry[] = []

  await Promise.all(
    activeUsers.map(async (user) => {
      try {
        const baseDir = await getUserDataDir(user.email)
        const blogJson = await readBlogJson(baseDir)
        const displayName = blogJson.blogDisplayName ?? formatSlug(user.blogSlug!)
        cards.push({ blogSlug: user.blogSlug!, displayName, postCount: blogJson.entries.length })
        for (const entry of blogJson.entries) {
          feed.push({
            blogSlug: user.blogSlug!,
            displayName,
            pagePath: entry.page_path,
            title: entry.title,
            publishedDate: entry.published_date,
          })
        }
      } catch {
        /* vault unreadable — skip */
      }
    }),
  )

  cards.sort((a, b) => a.displayName.localeCompare(b.displayName))
  feed.sort((a, b) => new Date(b.publishedDate).getTime() - new Date(a.publishedDate).getTime())

  return page({
    title: appName(),
    description: getCustomization().appDescription,
    body: renderToString(<DiscoverPage signedIn={!!session} cards={cards} feed={feed.slice(0, 20)} />),
  })
}

export async function blogListPage(blogSlug: string, pageParam: string | null): Promise<Response> {
  const pageNumber = parseInt(pageParam ?? '1', 10)
  const session = await getSession()

  const user = await getUserByBlogSlug(blogSlug)
  if (!user) return notFoundResponse()

  let entries: Awaited<ReturnType<typeof getPaginatedEntries>>['entries'] = []
  let totalPages = 1
  let blogTitle = formatSlug(blogSlug)
  try {
    const baseDir = await getBlogUserBaseDirBySlug(blogSlug)
    const blogJson = await readBlogJson(baseDir)
    blogTitle = blogJson.blogDisplayName ?? formatSlug(blogSlug)
    const result = await getPaginatedEntries(baseDir, pageNumber, 10)
    entries = result.entries
    totalPages = result.totalPages
  } catch {
    // Show the empty state if blog data is unreadable.
  }

  return page({
    title: appName(),
    description: getCustomization().appDescription,
    body: renderToString(
      <BlogListPage
        signedIn={!!session}
        blogSlug={blogSlug}
        blogTitle={blogTitle}
        entries={entries}
        pageNumber={Number.isNaN(pageNumber) ? 1 : pageNumber}
        totalPages={totalPages}
      />,
    ),
  })
}

export async function blogPostPage(blogSlug: string, slugParts: string[]): Promise<Response> {
  const { blogTitle } = getCustomization()
  const session = await getSession()

  // Reject path traversal.
  if (slugParts.some((s) => s === '..' || s === '.')) return notFoundResponse()

  let filePath: string
  try {
    filePath = slugParts.map(decodeURIComponent).join('/') + '.md'
  } catch {
    return notFoundResponse()
  }

  let baseDir = ''
  let entry: Awaited<ReturnType<typeof readBlogJson>>['entries'][number] | undefined
  try {
    baseDir = await getBlogUserBaseDirBySlug(blogSlug)
    const blogJson = await readBlogJson(baseDir)
    entry = blogJson.entries.find((e) => e.page_path === filePath)
  } catch {
    return notFoundResponse()
  }
  if (!entry) return notFoundResponse()

  let html: string
  try {
    // Read the declassified plaintext copy, never the live vault file: for an
    // encrypted vault the latter is ciphertext. See lib/blog.ts#publishFile.
    const rawContent = await readPublishedFile(baseDir, filePath)
    if (rawContent === null) return notFoundResponse()
    const parsed = parseFrontmatter(rawContent)
    html = await markdownToHtml(parsed.content, `/api/blog/media?blogSlug=${encodeURIComponent(blogSlug)}`)
  } catch {
    return notFoundResponse()
  }

  return page({
    title: appName(),
    description: getCustomization().appDescription,
    body: renderToString(
      <BlogPostPage
        signedIn={!!session}
        blogSlug={blogSlug}
        blogTitle={blogTitle}
        title={entry.title}
        publishedDate={entry.published_date}
        html={html}
      />,
    ),
  })
}

/**
 * A share link that leads nowhere (revoked, the note deleted, or never valid): still a 404, so
 * link previews and crawlers drop it, but a page that says what happened instead of a bare "404".
 */
export function shareGoneResponse(): Response {
  return page({
    title: 'This note is no longer available',
    extraHead: ['<meta name="robots" content="noindex, nofollow">'],
    body: renderToString(<ShareGonePage />),
    status: 404,
  })
}

export async function sharePage(token: string): Promise<Response> {
  if (!token || token.length > 100) return shareGoneResponse()

  try {
    const found = await findShareAcrossVaults(token)
    if (!found) return shareGoneResponse()

    const { entry, baseDir } = found
    // Read the declassified plaintext copy, never the live vault file.
    const rawContent = await readSharedFile(baseDir, entry.filePath)
    if (rawContent === null) return shareGoneResponse()
    const parsed = parseFrontmatter(rawContent)
    const title = (typeof parsed.data.title === 'string' && parsed.data.title) || entry.title
    const html = await markdownToHtml(parsed.content)
    const description = parsed.content.replace(/\s+/g, ' ').trim().slice(0, 200)

    const extra = [
      `<meta property="og:title" content="${escapeHtml(title)}">`,
      description ? `<meta property="og:description" content="${escapeHtml(description)}">` : '',
      '<meta property="og:type" content="article">',
      '<meta name="twitter:card" content="summary">',
      `<meta name="twitter:title" content="${escapeHtml(title)}">`,
      description ? `<meta name="twitter:description" content="${escapeHtml(description)}">` : '',
      '<meta name="robots" content="noindex, nofollow">',
    ].filter(Boolean)

    return page({
      title,
      description: description || undefined,
      extraHead: extra,
      body: renderToString(<SharePage title={title} html={html} />),
    })
  } catch {
    return shareGoneResponse()
  }
}
