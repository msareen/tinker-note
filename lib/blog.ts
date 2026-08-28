import fs from 'fs/promises'
import path from 'path'
import matter from 'gray-matter'
import { readFile, writeFile, getUserDataDir, getUserByBlogSlug, FileNotFoundError } from './fileSystem'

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

export async function publishFile(filePath: string, userBaseDir: string): Promise<void> {
  const { content: rawContent } = await readFile(filePath, userBaseDir)
  const parsed = matter(rawContent)

  if (parsed.data.isPublished === true) return // idempotent

  const publishedDate = new Date().toISOString()
  parsed.data.isPublished = true
  parsed.data.publishedDate = publishedDate

  const newContent = matter.stringify(parsed.content, parsed.data)
  await writeFile(filePath, newContent, userBaseDir, true)

  const title: string = (parsed.data.title as string | undefined) ?? path.basename(filePath, '.md')

  const blogJson = await readBlogJson(userBaseDir)
  const existingIdx = blogJson.entries.findIndex((e) => e.page_path === filePath)
  const entry: BlogEntry = { page_path: filePath, title, published_date: publishedDate }

  if (existingIdx >= 0) {
    blogJson.entries[existingIdx] = entry
  } else {
    blogJson.entries.push(entry)
  }

  await writeBlogJson(userBaseDir, blogJson)
}

export async function unpublishFile(filePath: string, userBaseDir: string): Promise<void> {
  // Update frontmatter (file may already be deleted — tolerate ENOENT)
  try {
    const { content: rawContent } = await readFile(filePath, userBaseDir)
    const parsed = matter(rawContent)

    if (parsed.data.isPublished !== undefined || parsed.data.publishedDate !== undefined) {
      delete parsed.data.isPublished
      delete parsed.data.publishedDate
      const newContent = matter.stringify(parsed.content, parsed.data)
      await writeFile(filePath, newContent, userBaseDir, true)
    }
  } catch (err) {
    // readFile now reports a missing note as FileNotFoundError rather than a
    // raw ENOENT; both mean "already gone", which is fine here — we still want
    // to strip the entry from .blog.json below.
    if (!(err instanceof FileNotFoundError) && (err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err
    }
  }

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

export async function rebuildBlog(userBaseDir: string): Promise<void> {
  const allFiles = await fs.readdir(userBaseDir, { recursive: true })
  const fallbackDate = new Date().toISOString()

  const candidates = (allFiles as string[]).filter(
    (rel) => rel.endsWith('.md') && !rel.split(path.sep).some((seg) => seg.startsWith('.'))
  )

  const results = await Promise.all(
    candidates.map(async (rel): Promise<BlogEntry | null> => {
      try {
        const { content: rawContent } = await readFile(rel, userBaseDir)
        const parsed = matter(rawContent)
        if (parsed.data.isPublished !== true) return null
        return {
          page_path: rel,
          title: (parsed.data.title as string | undefined) ?? path.basename(rel, '.md'),
          published_date: (parsed.data.publishedDate as string | undefined) ?? fallbackDate,
        }
      } catch {
        return null
      }
    })
  )

  const entries = results.filter((e): e is BlogEntry => e !== null)
  entries.sort((a, b) => new Date(b.published_date).getTime() - new Date(a.published_date).getTime())

  await writeBlogJson(userBaseDir, { entries })
}

export async function getBlogUserBaseDirBySlug(blogSlug: string): Promise<string> {
  const user = await getUserByBlogSlug(blogSlug)
  if (!user) throw new Error(`Blog not found: no user with blogSlug "${blogSlug}"`)
  return getUserDataDir(user.email)
}
