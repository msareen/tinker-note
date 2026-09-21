import fs from 'fs/promises'
import path from 'path'
import { getUserDataDir, getUserByBlogSlug } from './fileSystem'

export interface BlogEntry {
  page_path: string
  title: string
  published_date: string
}

export interface BlogJson {
  blogName?: string         // URL slug (no spaces); mirrors blogSlug in .users.json
  blogDisplayName?: string  // human-readable title shown in UI
  entries: BlogEntry[]
}

export function formatSlug(slug: string): string {
  return slug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
}

export function getBlogJsonPath(userBaseDir: string): string {
  return path.join(userBaseDir, '.blog.json')
}

export async function readBlogJson(userBaseDir: string): Promise<BlogJson> {
  const jsonPath = getBlogJsonPath(userBaseDir)
  try {
    const data = await fs.readFile(jsonPath, 'utf-8')
    return JSON.parse(data) as BlogJson
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { entries: [] }
    }
    throw err
  }
}

export async function writeBlogJson(userBaseDir: string, data: BlogJson): Promise<void> {
  const jsonPath = getBlogJsonPath(userBaseDir)
  // The vault folder may not exist yet for users approved before the folder
  // was provisioned on disk.
  await fs.mkdir(userBaseDir, { recursive: true })
  await fs.writeFile(jsonPath, JSON.stringify(data, null, 2), 'utf-8')
}

/**
 * Marks a note as published. `.blog.json` is the sole source of publish state —
 * the note itself is never read or rewritten.
 *
 * This used to set `isPublished`/`publishedDate` in the note's own YAML
 * frontmatter and rewrite the file (via `gray-matter`), with `rebuildBlog()`
 * as a recovery path that re-derived `.blog.json` by re-scanning every note's
 * frontmatter. Both are incompatible with an encrypted vault, where the server
 * cannot parse note content at all — and once `.blog.json` is authoritative,
 * a frontmatter-scanning rebuild has nothing left to reconstruct from. `title`
 * must therefore be supplied by the caller, which already has the plaintext in
 * hand (the user is looking at the open note when they click Publish).
 */
export async function publishFile(
  filePath: string,
  userBaseDir: string,
  title?: string,
): Promise<void> {
  const publishedDate = new Date().toISOString()
  const resolvedTitle = title?.trim() || path.basename(filePath, '.md')

  const blogJson = await readBlogJson(userBaseDir)
  const existingIdx = blogJson.entries.findIndex((e) => e.page_path === filePath)
  if (existingIdx >= 0) return // idempotent — already published

  const entry: BlogEntry = { page_path: filePath, title: resolvedTitle, published_date: publishedDate }
  blogJson.entries.push(entry)
  await writeBlogJson(userBaseDir, blogJson)
}

export async function unpublishFile(filePath: string, userBaseDir: string): Promise<void> {
  const blogJson = await readBlogJson(userBaseDir)
  blogJson.entries = blogJson.entries.filter((e) => e.page_path !== filePath)
  await writeBlogJson(userBaseDir, blogJson)
}

export async function getPublishedPaths(userBaseDir: string): Promise<string[]> {
  const blogJson = await readBlogJson(userBaseDir)
  return blogJson.entries.map((e) => e.page_path)
}

export async function getPaginatedEntries(
  userBaseDir: string,
  page: number,
  perPage: number
): Promise<{ entries: BlogEntry[]; total: number; totalPages: number }> {
  const blogJson = await readBlogJson(userBaseDir)
  const sorted = [...blogJson.entries].sort(
    (a, b) => new Date(b.published_date).getTime() - new Date(a.published_date).getTime()
  )
  const total = sorted.length
  const totalPages = Math.max(1, Math.ceil(total / perPage))
  const safePage = Math.min(Math.max(1, page), totalPages)
  const start = (safePage - 1) * perPage
  const entries = sorted.slice(start, start + perPage)
  return { entries, total, totalPages }
}

export async function getBlogUserBaseDirBySlug(blogSlug: string): Promise<string> {
  const user = await getUserByBlogSlug(blogSlug)
  if (!user) throw new Error(`Blog not found: no user with blogSlug "${blogSlug}"`)
  return getUserDataDir(user.email)
}
