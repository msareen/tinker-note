/**
 * Share links, shared by the CLI (`share`, `unshare`, `shared`, and `write` /
 * `todo` edits refreshing a shared note) and the MCP server (`share_note`,
 * `unshare_note`, `list_shared`, `write_note` and the todo tools).
 *
 * A share link is an unlisted public page at `<server>/share/<token>`, the same
 * as the app's "Share link" (`components/layout/Breadcrumb.tsx`). Like
 * publishing, it is client-side declassification: the client reads the note,
 * decrypts it if the vault is encrypted, and sends the **plaintext** to
 * `POST /api/share`, which stores a public, unencrypted copy. The server never
 * reads the vault file for this, so an edited note's public copy is only
 * refreshed when a client shares it again; `reshareIfShared` is what writes
 * call for that (the web app does the same on save, in
 * `hooks/useEditor.ts#redeclassifyIfNeeded`).
 *
 * The server keeps links right on its own when notes move: deleting a note
 * revokes its link, and a rename or move takes the link along.
 */
import { TinkerApiError, type TinkerClient } from './api.js'
import { hasMediaRefs } from './blog.js'
import { normalizeVaultPath } from './order.js'
import { shareableContent } from './shareContent.js'
import type { VaultSession } from './vault.js'

export const SHARE_WARNING =
  'A share link is a public page that is NOT end-to-end encrypted: anyone with the link can read the note, even if your vault is encrypted. It is not listed anywhere, and it is updated when the note changes.'

/** Shown when the shared note embeds attachments: the share page links them through the owner's signed-in media route. */
export const SHARE_MEDIA_WARNING =
  'This note has attachments (images, audio, files). They are not public: only you, signed in, see them on the shared page.'

export const REMOTE_SHARE_REFUSED =
  'Share links cannot be made or revoked through remote MCP, because they make a note public. Use the app, the CLI (`tinkernote share` / `tinkernote unshare`) or the local MCP server.'

/** Whether the server refused this request because it came through remote MCP and the route is not on the remote allowlist. */
export function isRemoteShareRefusal(err: unknown): boolean {
  return (
    err instanceof TinkerApiError &&
    err.status === 403 &&
    (err.body as { error?: unknown } | undefined)?.error === 'remote-mcp-not-allowed'
  )
}

/** The public URL of a share token. */
export function shareUrl(apiUrl: string, token: string): string {
  return `${apiUrl.replace(/\/+$/, '')}/share/${encodeURIComponent(token)}`
}

/**
 * The link to show: the server's own (its public origin) when it sends one. Building it from
 * `config.apiUrl` is only right for a client that reached the server at its public address; the
 * remote MCP service reaches it at an internal one (`--app-url http://127.0.0.1:3000`).
 */
function linkFor(apiUrl: string, r: { token: string; url?: string }): string {
  return typeof r.url === 'string' && /^https?:\/\//.test(r.url) ? r.url : shareUrl(apiUrl, r.token)
}

export interface ShareResult {
  path: string
  title: string
  url: string
  /** It already had a link: the same link stays and its public copy was replaced. */
  reshared: boolean
  warnings: string[]
}

async function isShared(client: TinkerClient, notePath: string): Promise<boolean> {
  return ((await client.sharedPaths()).sharedPaths ?? []).includes(notePath)
}

/**
 * Reads `notePath` (decrypting it if needed) and makes or refreshes its share
 * link. A todo is shared as a readable page, any other note as it is
 * (`shareableContent`, the same text the app sends). Throws the client's errors
 * (a missing note is a 404, a note over 1 MB a 413).
 */
export async function shareNote(session: VaultSession, notePath: string): Promise<ShareResult> {
  const path = normalizeVaultPath(notePath)
  const { content } = await session.readNote(path)
  const reshared = await isShared(session.client, path)
  const body = shareableContent(path, content)
  const shared = await session.client.share(path, body.title, body.content)
  return {
    path,
    title: body.title,
    url: linkFor(session.client.config.apiUrl, shared),
    reshared,
    warnings: hasMediaRefs(body.content) ? [SHARE_MEDIA_WARNING] : [],
  }
}

export interface UnshareResult {
  path: string
  /** `false` when the note had no link (nothing was changed). */
  wasShared: boolean
}

/** Revokes a note's share link: the URL stops working and the public copy is deleted. A note with no link is left alone. */
export async function unshareNote(client: TinkerClient, notePath: string): Promise<UnshareResult> {
  const path = normalizeVaultPath(notePath)
  if (!(await isShared(client, path))) return { path, wasShared: false }
  await client.unshare(path)
  return { path, wasShared: true }
}

export interface SharedList {
  links: { path: string; url: string }[]
}

/** Every note with a share link, and the link. */
export async function listShared(client: TinkerClient): Promise<SharedList> {
  const status = await client.sharedPaths()
  const apiUrl = client.config.apiUrl
  if (Array.isArray(status.shares)) {
    return { links: status.shares.map((s) => ({ path: s.path, url: linkFor(apiUrl, s) })) }
  }
  // An older server lists paths only: ask for each token.
  const links: SharedList['links'] = []
  for (const p of status.sharedPaths ?? []) {
    const r = await client.shareToken(p)
    if (r.token) links.push({ path: p, url: linkFor(apiUrl, { token: r.token, url: r.url }) })
  }
  return { links }
}

/**
 * After a note is written: if it has a share link, send the new plaintext so
 * the public copy matches. Returns the link when it reshared, `null` when the
 * note isn't shared. Never throws: a failed refresh is returned as `error` so
 * the write itself (which already succeeded) is not reported as failed.
 */
export async function reshareIfShared(
  session: VaultSession,
  notePath: string,
  plaintext: string,
): Promise<{ url: string } | { error: string } | null> {
  const path = normalizeVaultPath(notePath)
  let shared: boolean
  try {
    shared = await isShared(session.client, path)
  } catch {
    // Can't tell (an older server that refuses the status route to remote MCP,
    // or a network blip): stay quiet rather than warn on every write.
    return null
  }
  if (!shared) return null
  try {
    const body = shareableContent(path, plaintext)
    const shared = await session.client.share(path, body.title, body.content)
    return { url: linkFor(session.client.config.apiUrl, shared) }
  } catch (err) {
    if (isRemoteShareRefusal(err)) {
      return { error: 'The note was saved. It has a share link, but remote MCP cannot update the shared copy, which still shows the previous version: share it again from the app or with `tinkernote share`.' }
    }
    return { error: `The note was saved, but its shared copy could not be updated: ${err instanceof Error ? err.message : String(err)}. Share it again.` }
  }
}

// --- output shared by the CLI and the MCP tools (parity: same text in both) ---

export function formatShare(r: ShareResult): string {
  const head = r.reshared ? `updated the shared copy of ${r.path}` : `shared ${r.path}`
  return [`${head} → ${r.url}`, ...r.warnings.map((w) => `warning: ${w}`)].join('\n')
}

export function formatUnshare(r: UnshareResult): string {
  return r.wasShared ? `revoked the share link of ${r.path}` : `${r.path} has no share link; nothing changed`
}

export function formatSharedList(l: SharedList): string {
  if (l.links.length === 0) return 'no notes have a share link'
  return [`${l.links.length} shared`, ...l.links.map((s) => `  ${s.path} → ${s.url}`)].join('\n')
}

/** The line `write` / `write_note` / todo edits add after saving, or `null` when the note isn't shared. */
export function formatReshare(r: Awaited<ReturnType<typeof reshareIfShared>>): string | null {
  if (!r) return null
  return 'url' in r ? `also updated its shared copy → ${r.url}` : `warning: ${r.error}`
}
