/**
 * Publishing notes to the user's blog, shared by the CLI (`publish`,
 * `unpublish`, `published`, and `write` refreshing a published note) and the
 * MCP server (`publish_note`, `unpublish_note`, `list_published`, `write_note`).
 *
 * Publishing is client-side declassification, the same as in the web app
 * (`components/layout/Breadcrumb.tsx`): the client reads the note, decrypts it
 * if the vault is encrypted, and sends the **plaintext** to
 * `POST /api/blog/publish`, which stores a public, unencrypted copy. The server
 * never reads the vault file for this, so an edited note's public copy is only
 * refreshed when a client publishes it again; `republishIfPublished` is what
 * `write` / `write_note` call for that (the web app does the same on save, in
 * `hooks/useEditor.ts#redeclassifyIfNeeded`).
 */
import { TinkerApiError, type BlogConfigResult, type TinkerClient } from './api.js'
import { normalizeVaultPath } from './order.js'
import type { VaultSession } from './vault.js'

/** The note's frontmatter `title`, if it has one. Dependency-free: reads `title:` from a leading `---` block. */
export function noteTitle(markdown: string): string | undefined {
  const text = markdown.replace(/^﻿/, '')
  if (!/^---\r?\n/.test(text)) return undefined
  const end = text.search(/\r?\n---\s*(\r?\n|$)/)
  if (end === -1) return undefined
  for (const line of text.slice(text.indexOf('\n') + 1, end).split(/\r?\n/)) {
    const m = /^title:\s*(.*?)\s*$/.exec(line)
    if (!m) continue
    const value = m[1].replace(/^(['"])(.*)\1$/, '$2').trim()
    return value || undefined
  }
  return undefined
}

/** The public URL of a published note: `<server>/blog/<blogName>/<path without .md>`, as the blog list links it. */
export function postUrl(apiUrl: string, blogName: string, notePath: string): string {
  const slug = notePath.replace(/\.md$/, '').split('/').map(encodeURIComponent).join('/')
  return `${apiUrl.replace(/\/+$/, '')}/blog/${encodeURIComponent(blogName)}/${slug}`
}

/** Whether the note embeds vault attachments (`media://…`). */
export function hasMediaRefs(markdown: string): boolean {
  return /\(media:\/\/[^)]+\)/.test(markdown)
}

/** Shown when an encrypted vault's note with attachments is published. The web app has the same limit today. */
export const ENCRYPTED_MEDIA_WARNING =
  'This vault is encrypted, so its attachments are stored encrypted and are published as they are: images and audio in this note will not display on the blog.'

/**
 * Whether the server refused this request because it came through remote MCP
 * and the route is not on the remote allowlist (`403 remote-mcp-not-allowed`).
 * Publishing and unpublishing are kept off that list: they make a note public.
 */
export function isRemoteMcpRefusal(err: unknown): boolean {
  return (
    err instanceof TinkerApiError &&
    err.status === 403 &&
    (err.body as { error?: unknown } | undefined)?.error === 'remote-mcp-not-allowed'
  )
}

export const REMOTE_PUBLISH_REFUSED =
  'Publishing and unpublishing are not available through remote MCP, because they make a note public. Use the app, the CLI (`tinkernote publish` / `tinkernote unpublish`) or the local MCP server.'

export const PUBLIC_WARNING =
  'Publishing creates a public copy that is NOT end-to-end encrypted: anyone with the link can read it, even if your vault is encrypted.'

export interface PublishResult {
  path: string
  title?: string
  url: string
  /** It was already published; its public copy was replaced. */
  republished: boolean
  warnings: string[]
}

async function isPublished(client: TinkerClient, notePath: string): Promise<boolean> {
  return ((await client.publishedPaths()).publishedPaths ?? []).includes(notePath)
}

/**
 * Where links to the blog start: the server's public origin when it says (`publicOrigin`), else the
 * URL this client calls. Only the first is right for the remote MCP service, which reaches the app
 * at an internal address (`--app-url http://127.0.0.1:3000`).
 */
function blogOrigin(client: TinkerClient, config: BlogConfigResult): string {
  const o = config.publicOrigin
  return (typeof o === 'string' && /^https?:\/\/[^/]+$/.test(o) ? o : client.config.apiUrl).replace(/\/+$/, '')
}

async function urlFor(client: TinkerClient, notePath: string): Promise<string> {
  const config = await client.blogConfig()
  return postUrl(blogOrigin(client, config), config.blogName, notePath)
}

async function warningsFor(session: VaultSession, content: string): Promise<string[]> {
  if (!hasMediaRefs(content)) return []
  const { vault } = await session.vaultSummary()
  return vault === 'end-to-end' || vault === 'server-managed' ? [ENCRYPTED_MEDIA_WARNING] : []
}

/**
 * Reads `notePath` (decrypting it if needed) and publishes it. `title` defaults
 * to the note's frontmatter `title`; with neither, the server uses the file name.
 * Throws the client's errors (a missing note is a 404, a note over 1 MB a 413).
 */
export async function publishNote(session: VaultSession, notePath: string, opts: { title?: string } = {}): Promise<PublishResult> {
  const path = normalizeVaultPath(notePath)
  const { content } = await session.readNote(path)
  const title = opts.title?.trim() || noteTitle(content)
  const republished = await isPublished(session.client, path)
  await session.client.publish(path, title, content)
  return { path, ...(title ? { title } : {}), url: await urlFor(session.client, path), republished, warnings: await warningsFor(session, content) }
}

export interface UnpublishResult {
  path: string
  /** `false` when the note wasn't published (nothing was changed). */
  wasPublished: boolean
}

/** Removes a note's public copy. A note that isn't published is left alone and reported as such. */
export async function unpublishNote(client: TinkerClient, notePath: string): Promise<UnpublishResult> {
  const path = normalizeVaultPath(notePath)
  if (!(await isPublished(client, path))) return { path, wasPublished: false }
  await client.unpublish(path)
  return { path, wasPublished: true }
}

export interface PublishedList {
  blogName: string
  blogUrl: string
  posts: { path: string; url: string }[]
}

/** Every published note with its public URL. */
export async function listPublished(client: TinkerClient): Promise<PublishedList> {
  const [{ publishedPaths }, config] = await Promise.all([client.publishedPaths(), client.blogConfig()])
  const { blogName } = config
  const origin = blogOrigin(client, config)
  return {
    blogName,
    blogUrl: `${origin}/blog/${encodeURIComponent(blogName)}`,
    posts: (publishedPaths ?? []).map((p) => ({ path: p, url: postUrl(origin, blogName, p) })),
  }
}

/**
 * After a note is written: if it is published, send the new plaintext so the
 * public copy matches. Returns the post URL when it republished, `null` when the
 * note isn't published. Never throws: a failed refresh is returned as `error`
 * so the write itself (which already succeeded) is not reported as failed.
 */
export async function republishIfPublished(
  session: VaultSession,
  notePath: string,
  plaintext: string,
): Promise<{ url: string } | { error: string } | null> {
  const path = normalizeVaultPath(notePath)
  let published: boolean
  try {
    published = await isPublished(session.client, path)
  } catch {
    // Can't tell (an older server that refuses the status route to remote MCP,
    // or a network blip): stay quiet rather than warn on every write.
    return null
  }
  if (!published) return null
  try {
    await session.client.publish(path, noteTitle(plaintext), plaintext)
    return { url: await urlFor(session.client, path) }
  } catch (err) {
    if (isRemoteMcpRefusal(err)) {
      return { error: 'The note was saved. It is published, but remote MCP cannot update its public copy, which still shows the previous version: republish it from the app or with `tinkernote publish`.' }
    }
    return { error: `The note was saved, but its public copy could not be updated: ${err instanceof Error ? err.message : String(err)}. Publish it again.` }
  }
}

// --- output shared by the CLI and the MCP tools (parity: same text in both) ---

export function formatPublish(r: PublishResult): string {
  const head = r.republished ? `updated the public copy of ${r.path}` : `published ${r.path}`
  return [`${head} → ${r.url}`, ...r.warnings.map((w) => `warning: ${w}`)].join('\n')
}

export function formatUnpublish(r: UnpublishResult): string {
  return r.wasPublished ? `unpublished ${r.path}` : `${r.path} is not published; nothing changed`
}

export function formatPublishedList(l: PublishedList): string {
  if (l.posts.length === 0) return `nothing is published on ${l.blogUrl}`
  return [`${l.posts.length} published on ${l.blogUrl}`, ...l.posts.map((p) => `  ${p.path} → ${p.url}`)].join('\n')
}

/** The line `write` / `write_note` add after saving, or `null` when the note isn't published. */
export function formatRepublish(r: Awaited<ReturnType<typeof republishIfPublished>>): string | null {
  if (!r) return null
  return 'url' in r ? `also updated its public copy → ${r.url}` : `warning: ${r.error}`
}
