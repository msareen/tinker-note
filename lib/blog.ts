import fs from 'fs/promises'
import path from 'path'
import { getUserDataDir, getUserByBlogSlug, resolveSafePath } from './fileSystem'
import { getMediaDirPath } from './media'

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

// ---------------------------------------------------------------------------
// .published/ — the declassified plaintext copy a published note lives as
// ---------------------------------------------------------------------------
//
// `publishFile` receives plaintext from the client (which already had to
// decrypt it to display it — see components/layout/Breadcrumb.tsx), and
// writes it here rather than the server ever reading the live vault file.
// For an encrypted vault, the vault copy stays ciphertext; the world only
// ever sees this copy. `page_path` is reused as the relative path under
// `.published/` (not renamed to a slug) so the existing URL-matching logic
// (`app/blog/[blogSlug]/[...slug]/page.tsx` deriving `filePath` from the URL
// segments and comparing against `entry.page_path`) needs no changes.

function publishedDir(userBaseDir: string): string {
  return path.join(userBaseDir, '.published')
}

function publishedMediaDir(userBaseDir: string): string {
  return path.join(publishedDir(userBaseDir), 'media')
}

async function writePublishedCopy(userBaseDir: string, filePath: string, content: string): Promise<void> {
  const dir = publishedDir(userBaseDir)
  const absPath = resolveSafePath(filePath, dir)
  await fs.mkdir(path.dirname(absPath), { recursive: true })
  await fs.writeFile(absPath, content, 'utf-8')
}

async function deletePublishedCopy(userBaseDir: string, filePath: string): Promise<void> {
  const absPath = resolveSafePath(filePath, publishedDir(userBaseDir))
  await fs.unlink(absPath).catch((err) => {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  })
}

/** Reads a published note's raw content, or `null` if it isn't published. */
export async function readPublishedFile(userBaseDir: string, filePath: string): Promise<string | null> {
  try {
    const absPath = resolveSafePath(filePath, publishedDir(userBaseDir))
    return await fs.readFile(absPath, 'utf-8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

const MEDIA_REF_RE = /\(media:\/\/([^)]+)\)/g

/**
 * Copies every `media://` reference in `content` from `.media/` into
 * `.published/media/`, so `GET /api/blog/media` can serve exactly the files a
 * published post actually references — never the owner's whole media
 * library (see `app/api/blog/media/route.ts`'s doc comment for the bug this
 * closes). Best-effort per file: a reference to media that no longer exists
 * doesn't fail the publish.
 */
async function copyReferencedMedia(userBaseDir: string, content: string): Promise<void> {
  const filenames = new Set<string>()
  for (const match of content.matchAll(MEDIA_REF_RE)) {
    // A ref can carry a size suffix, e.g. media://uuid.jpg|w:300 — the
    // filename is only the part before the first '|'.
    const filename = match[1].split('|')[0]
    if (filename) filenames.add(filename)
  }
  if (filenames.size === 0) return

  const srcDir = getMediaDirPath(userBaseDir)
  const destDir = publishedMediaDir(userBaseDir)
  await fs.mkdir(destDir, { recursive: true })

  await Promise.all(
    [...filenames].map(async (filename) => {
      // Bare-name guard — these come from note content, not a trusted index.
      if (filename.includes('/') || filename.includes('\\') || filename.includes('..')) return
      try {
        await fs.copyFile(path.join(srcDir, filename), path.join(destDir, filename))
      } catch {
        // Referenced media that's missing/unreadable — publish anyway.
      }
    }),
  )
}

/**
 * Marks a note as published. `.blog.json` is the sole source of publish state
 * — the note itself is never read from the vault; `content` is exactly what
 * the caller already has decrypted in the editor.
 *
 * This used to set `isPublished`/`publishedDate` in the note's own YAML
 * frontmatter and rewrite the file (via `gray-matter`), with `rebuildBlog()`
 * as a recovery path that re-derived `.blog.json` by re-scanning every note's
 * frontmatter. Both are incompatible with an encrypted vault, where the server
 * cannot parse note content at all — and once `.blog.json` is authoritative,
 * a frontmatter-scanning rebuild has nothing left to reconstruct from. `title`
 * must therefore be supplied by the caller, which already has the plaintext in
 * hand (the user is looking at the open note when they click Publish).
 *
 * Idempotent on the `.blog.json` entry (an already-published date is kept),
 * but the `.published/` copy is **always** overwritten — this same function
 * is what re-declassifies an edited note on save (`hooks/useEditor.ts`), so a
 * no-op on the file write would leave the public copy stale forever.
 */
export async function publishFile(
  filePath: string,
  userBaseDir: string,
  title: string | undefined,
  content: string,
): Promise<void> {
  const blogJson = await readBlogJson(userBaseDir)
  const existingIdx = blogJson.entries.findIndex((e) => e.page_path === filePath)
  const publishedDate = existingIdx >= 0 ? blogJson.entries[existingIdx].published_date : new Date().toISOString()
  const resolvedTitle = title?.trim() || path.basename(filePath, '.md')

  const entry: BlogEntry = { page_path: filePath, title: resolvedTitle, published_date: publishedDate }
  if (existingIdx >= 0) blogJson.entries[existingIdx] = entry
  else blogJson.entries.push(entry)

  await writePublishedCopy(userBaseDir, filePath, content)
  await copyReferencedMedia(userBaseDir, content)
  await writeBlogJson(userBaseDir, blogJson)
}

export async function unpublishFile(filePath: string, userBaseDir: string): Promise<void> {
  const blogJson = await readBlogJson(userBaseDir)
  blogJson.entries = blogJson.entries.filter((e) => e.page_path !== filePath)
  await writeBlogJson(userBaseDir, blogJson)
  // Published media is intentionally left in place — another still-published
  // post may reference the same file, and pruning would need a full
  // referenced-by-anything scan. Orphaned published media is a disk-space
  // nit, not a confidentiality issue (it was already public).
  await deletePublishedCopy(userBaseDir, filePath)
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

/** Absolute path to a published media file, or `null` if it was never copied there (never published, or reference was stale). */
export function getPublishedMediaPath(userBaseDir: string, filename: string): string {
  return resolveSafePath(filename, publishedMediaDir(userBaseDir))
}
