/**
 * MCP tool definitions. Every tool goes through a {@link VaultSession} so an
 * encrypted vault is decrypted/encrypted locally, on this machine, with the key
 * in the user's own CLI config — the exact same code path the other CLI
 * commands use. Only envelopes ever reach the server.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { TinkerApiError, TinkerConfigError, type TreeNode } from '../../connected-lib/src/api.js'
import { VaultSession } from '../../connected-lib/src/vault.js'
import { formatReorder, ReorderError, reorderInFolder, type ReorderTarget } from '../../connected-lib/src/order.js'
import { formatPin, formatPinnedList, listPinned, PinError, setPin } from '../../connected-lib/src/pin.js'
import {
  formatPublish,
  formatPublishedList,
  formatRepublish,
  formatUnpublish,
  isRemoteMcpRefusal,
  listPublished,
  publishNote,
  REMOTE_PUBLISH_REFUSED,
  republishIfPublished,
  unpublishNote,
} from '../../connected-lib/src/blog.js'
import {
  formatReshare,
  formatShare,
  formatSharedList,
  formatUnshare,
  listShared,
  REMOTE_SHARE_REFUSED,
  reshareIfShared,
  shareNote,
  unshareNote,
} from '../../connected-lib/src/share.js'
import {
  emptyRecycleBin,
  formatDeletedList,
  formatEmpty,
  formatPurge,
  formatRestore,
  listDeleted,
  purgeDeleted,
  readDeleted,
  RecycleError,
  REMOTE_PURGE_REFUSED,
  restoreDeleted,
} from '../../connected-lib/src/recycle.js'
import { registerTodoTools } from './todoTools.js'

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean }

const text = (value: string, isError = false): ToolResult =>
  isError ? { content: [{ type: 'text', text: value }], isError } : { content: [{ type: 'text', text: value }] }

const AUTH_HINT =
  'Ask the user to run `tinkernote auth` (or `npx @msareen/tinker-note-cli auth`) to save their tnk_ API key, then retry.'
// Compact JSON: results go to a model, and indentation only costs tokens.
const json = (value: unknown): ToolResult => text(JSON.stringify(value))

/** Maps any failure to an MCP tool error rather than a transport-level one, so the model can read and react to it. */
async function run(fn: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof TinkerConfigError) {
      return text(err.message.includes('tinkernote auth') ? err.message : `${err.message}\n${AUTH_HINT}`, true)
    }
    if (err instanceof TinkerApiError) {
      return { content: [{ type: 'text', text: err.message }], isError: true }
    }
    return { content: [{ type: 'text', text: `Unexpected error: ${err instanceof Error ? err.message : String(err)}` }], isError: true }
  }
}

/** Vault paths are relative: drop leading `/` or `./` and trailing `/` a model might add. */
function normalizeFolder(p?: string): string {
  return (p ?? '').trim().replace(/^(\.\/|\/)+/, '').replace(/\/+$/, '')
}

/** Flattens the tree to `{ type, path }` rows, optionally limited to the subtree under `prefix`. */
function flatten(nodes: TreeNode[], prefix: string, out: { type: string; path: string }[] = []) {
  for (const n of nodes) {
    if (!prefix || n.path === prefix || n.path.startsWith(prefix + '/')) {
      out.push({ type: n.type, path: n.path })
    }
    if (n.children?.length) flatten(n.children, prefix, out)
  }
  return out
}

const notePath = z.string().min(1).describe('Vault-relative path, e.g. "projects/ideas.md"')

/**
 * Registers every tool on `server`. `getSession` is called per tool call, not
 * up front, so a missing or broken config surfaces as a readable tool error
 * (with the `tinkernote auth` hint) instead of a server that fails to start.
 */
export function registerTools(
  server: McpServer,
  getSession: () => VaultSession,
  oauthScopes?: string[],
): void {
  const authMetadata = oauthScopes && {
    securitySchemes: [{ type: 'oauth2', scopes: oauthScopes }],
  }
  const session = () => getSession()
  const client = () => getSession().client

  server.registerTool(
    'list_notes',
    {
      _meta: authMetadata,
      title: 'List notes and folders',
      description:
        "Lists notes (.md files) and folders in the vault, optionally limited to a folder. Items inside each folder come back in the vault's sidebar order (the folder's manual order), so this is also how to read the current order before reorder_note.",
      inputSchema: { path: z.string().optional().describe('Only list this folder and below. Omit for the whole vault.') },
      annotations: { readOnlyHint: true },
    },
    ({ path }) =>
      run(async () => {
        const prefix = normalizeFolder(path)
        const rows = flatten((await client().listTree()).tree ?? [], prefix)
        // An unknown folder would otherwise look exactly like an empty one.
        if (prefix && rows.length === 0) return { ...text(`No folder or note at "${prefix}"`), isError: true }
        return json(rows)
      })
  )

  server.registerTool(
    'read_note',
    {
      _meta: authMetadata,
      title: 'Read a note',
      description: 'Returns the full markdown content of a note (decrypted if the vault is end-to-end encrypted).',
      inputSchema: { path: notePath },
      annotations: { readOnlyHint: true },
    },
    ({ path }) => run(async () => text((await session().readNote(path)).content))
  )

  server.registerTool(
    'write_note',
    {
      _meta: authMetadata,
      title: 'Create or overwrite a note',
      description:
        'Creates the note, or replaces its entire content if it exists. Read the note first if you need to preserve existing content.',
      inputSchema: { path: notePath, content: z.string().describe('Full markdown content') },
      annotations: { destructiveHint: true, idempotentHint: true },
    },
    ({ path, content }) =>
      run(async () => {
        const { created } = await session().writeNote(path, content)
        // A published or shared note's public copy is refreshed too, as the app does on save.
        const republish = created ? null : formatRepublish(await republishIfPublished(session(), path, content))
        const reshare = created ? null : formatReshare(await reshareIfShared(session(), path, content))
        return text([`${created ? 'created' : 'updated'} ${path}`, republish, reshare].filter(Boolean).join('\n'))
      })
  )

  server.registerTool(
    'publish_note',
    {
      _meta: authMetadata,
      title: 'Publish a note to the public blog',
      description:
        "Publishes a note on the user's public blog and returns its URL. This makes the note PUBLIC ON THE INTERNET and NOT end-to-end encrypted: anyone with the link can read it, even if the vault is encrypted. Only call it when the user has explicitly asked to publish this note. Publishing an already-published note replaces its public copy. The title is the note's frontmatter title unless one is given. Not available through remote MCP.",
      inputSchema: {
        path: notePath,
        title: z.string().optional().describe("Post title. Defaults to the note's frontmatter title, then the file name."),
      },
      annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    ({ path, title }) =>
      run(async () => {
        try {
          return text(formatPublish(await publishNote(session(), path, { title })))
        } catch (err) {
          if (isRemoteMcpRefusal(err)) return text(REMOTE_PUBLISH_REFUSED, true)
          throw err
        }
      })
  )

  server.registerTool(
    'unpublish_note',
    {
      _meta: authMetadata,
      title: 'Remove a note from the public blog',
      description:
        "Takes a published note off the user's public blog (the note itself stays in the vault). A note that isn't published is left alone. Not available through remote MCP.",
      inputSchema: { path: notePath },
      annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    ({ path }) =>
      run(async () => {
        try {
          return text(formatUnpublish(await unpublishNote(client(), path)))
        } catch (err) {
          if (isRemoteMcpRefusal(err)) return text(REMOTE_PUBLISH_REFUSED, true)
          throw err
        }
      })
  )

  server.registerTool(
    'list_published',
    {
      _meta: authMetadata,
      title: 'List published notes',
      description: "Lists the notes published on the user's public blog, with their public URLs.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    () => run(async () => text(formatPublishedList(await listPublished(client()))))
  )

  server.registerTool(
    'share_note',
    {
      _meta: authMetadata,
      title: 'Make a share link for a note',
      description:
        "Makes a share link for a note (an unlisted public page, as the app's \"Share link\") and returns its URL. Anyone with the link can read the note: the page is PUBLIC and NOT end-to-end encrypted, even if the vault is. Only call it when the user has explicitly asked to share this note. Sharing a note that already has a link keeps the link and refreshes the page. A todo is shared as a readable page. write_note and the todo tools keep a shared note's page up to date; delete_note revokes the link and move_note takes it along. Not available through remote MCP.",
      inputSchema: { path: notePath },
      annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    ({ path }) =>
      run(async () => {
        try {
          return text(formatShare(await shareNote(session(), path)))
        } catch (err) {
          if (isRemoteMcpRefusal(err)) return text(REMOTE_SHARE_REFUSED, true)
          throw err
        }
      })
  )

  server.registerTool(
    'unshare_note',
    {
      _meta: authMetadata,
      title: "Revoke a note's share link",
      description:
        "Revokes a note's share link: the URL stops working and its public copy is deleted (the note itself stays in the vault). A note with no link is left alone. Not available through remote MCP.",
      inputSchema: { path: notePath },
      annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    ({ path }) =>
      run(async () => {
        try {
          return text(formatUnshare(await unshareNote(client(), path)))
        } catch (err) {
          if (isRemoteMcpRefusal(err)) return text(REMOTE_SHARE_REFUSED, true)
          throw err
        }
      })
  )

  server.registerTool(
    'list_shared',
    {
      _meta: authMetadata,
      title: 'List shared notes',
      description: 'Lists the notes that have a share link, with their links.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    () => run(async () => text(formatSharedList(await listShared(client()))))
  )

  server.registerTool(
    'delete_note',
    {
      _meta: authMetadata,
      title: 'Delete a note',
      description: 'Deletes a note (moved to the vault recycle bin).',
      inputSchema: { path: notePath },
      annotations: { destructiveHint: true },
    },
    ({ path }) =>
      run(async () => {
        await client().remove(path)
        return text(`deleted ${path}`)
      })
  )

  // --- the recycle bin (connected-lib/src/recycle.ts, the CLI's `trash`) ---
  const deletedRef = z
    .string()
    .min(1)
    .describe('The deleted note: its id (or the first 8 characters, as list_deleted shows) or the path it was deleted from.')
  const recycle = (fn: () => Promise<ToolResult>) =>
    run(async () => {
      try {
        return await fn()
      } catch (err) {
        if (err instanceof RecycleError) return text(err.message, true)
        if (isRemoteMcpRefusal(err)) return text(REMOTE_PURGE_REFUSED, true)
        throw err
      }
    })

  server.registerTool(
    'list_deleted',
    {
      _meta: authMetadata,
      title: 'List the recycle bin',
      description:
        'Lists deleted notes in the recycle bin, newest first: short id, when it was deleted (UTC), the path it was deleted from, and size. delete_note moves notes here.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    () => recycle(async () => text(formatDeletedList(await listDeleted(client()))))
  )

  server.registerTool(
    'read_deleted',
    {
      _meta: authMetadata,
      title: 'Read a deleted note',
      description: 'Returns the full content of a note in the recycle bin (decrypted if the vault is end-to-end encrypted), e.g. to check it before restoring.',
      inputSchema: { ref: deletedRef },
      annotations: { readOnlyHint: true },
    },
    ({ ref }) => recycle(async () => text((await readDeleted(session(), ref)).content))
  )

  server.registerTool(
    'restore_deleted',
    {
      _meta: authMetadata,
      title: 'Restore a deleted note',
      description:
        'Puts a note from the recycle bin back where it was deleted from. If that path is taken, it is restored beside it as "name (restored N).md". A path deleted more than once means its newest deletion.',
      inputSchema: { ref: deletedRef },
      annotations: { destructiveHint: false },
    },
    ({ ref }) => recycle(async () => text(formatRestore(await restoreDeleted(client(), ref))))
  )

  server.registerTool(
    'purge_deleted',
    {
      _meta: authMetadata,
      title: 'Delete a note from the recycle bin for good',
      description:
        'Permanently deletes one note from the recycle bin. This cannot be undone: only call it when the user has explicitly asked to delete this note for good. A path deleted more than once must be named by id. Not available through remote MCP.',
      inputSchema: { ref: deletedRef },
      annotations: { destructiveHint: true },
    },
    ({ ref }) => recycle(async () => text(formatPurge(await purgeDeleted(client(), ref))))
  )

  server.registerTool(
    'empty_recycle_bin',
    {
      _meta: authMetadata,
      title: 'Empty the recycle bin',
      description:
        'Permanently deletes every note in the recycle bin. This cannot be undone: only call it when the user has explicitly asked to empty the recycle bin. Not available through remote MCP.',
      inputSchema: {},
      annotations: { destructiveHint: true },
    },
    () => recycle(async () => text(formatEmpty(await emptyRecycleBin(client()))))
  )

  server.registerTool(
    'move_note',
    {
      _meta: authMetadata,
      title: 'Rename or move a note or folder',
      description: 'Renames or moves a note or folder. Fails if the destination already exists.',
      inputSchema: { oldPath: notePath, newPath: notePath },
      annotations: { destructiveHint: false },
    },
    ({ oldPath, newPath }) =>
      run(async () => {
        await client().move(oldPath, newPath)
        return text(`moved ${oldPath} -> ${newPath}`)
      })
  )

  server.registerTool(
    'reorder_note',
    {
      _meta: authMetadata,
      title: 'Change a note or folder\'s position in its folder',
      description:
        'Moves a note or folder to a new position inside the folder it is already in (the sidebar\'s manual order). Give exactly one of: position ("top", "bottom" or a 1-based number), before (a sibling path) or after (a sibling path). Use list_notes on the folder to see the current order. Returns the folder\'s new order as a numbered list. To move to another folder, use move_note.',
      inputSchema: {
        path: notePath,
        position: z
          .union([z.enum(['top', 'bottom']), z.number().int().min(1)])
          .optional()
          .describe('"top", "bottom", or a 1-based position (past the end means last)'),
        before: z.string().min(1).optional().describe('Place it just before this sibling (vault-relative path)'),
        after: z.string().min(1).optional().describe('Place it just after this sibling (vault-relative path)'),
      },
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    ({ path, position, before, after }) =>
      run(async () => {
        const given = [position !== undefined, before !== undefined, after !== undefined].filter(Boolean).length
        if (given !== 1) return text('Give exactly one of position, before or after.', true)
        const target: ReorderTarget =
          position !== undefined ? { position } : before !== undefined ? { before } : { after: after! }
        try {
          return text(formatReorder(await reorderInFolder(client(), path, target)))
        } catch (err) {
          if (err instanceof ReorderError) return text(err.message, true)
          throw err
        }
      })
  )

  const pinTool = (pinned: boolean) =>
    ({ path }: { path: string }) =>
      run(async () => {
        try {
          return text(formatPin(await setPin(client(), path, pinned)))
        } catch (err) {
          if (err instanceof PinError) return text(err.message, true)
          throw err
        }
      })

  server.registerTool(
    'pin_note',
    {
      _meta: authMetadata,
      title: 'Pin a note or folder',
      description:
        "Pins a note or folder, which keeps it at hand in the app's sidebar (marked with a pin). Pinning an already-pinned item changes nothing. Returns the vault's pinned list. A pin follows its note through renames and moves.",
      inputSchema: { path: notePath },
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    pinTool(true)
  )

  server.registerTool(
    'unpin_note',
    {
      _meta: authMetadata,
      title: 'Unpin a note or folder',
      description: 'Removes the pin from a note or folder (the item itself is untouched). Returns the vault\'s pinned list.',
      inputSchema: { path: notePath },
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    pinTool(false)
  )

  server.registerTool(
    'list_pinned',
    {
      _meta: authMetadata,
      title: 'List pinned notes and folders',
      description: 'Lists the pinned notes and folders, in the order they were pinned (folders end in "/").',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    () => run(async () => text(formatPinnedList(await listPinned(client()))))
  )

  server.registerTool(
    'create_folder',
    {
      _meta: authMetadata,
      title: 'Create a folder',
      description: 'Creates a folder in the vault.',
      inputSchema: { path: notePath },
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    ({ path }) =>
      run(async () => {
        await client().mkdir(path)
        return text(`created folder ${path}`)
      })
  )

  server.registerTool(
    'remove_folder',
    {
      _meta: authMetadata,
      title: 'Delete an empty folder',
      description: 'Deletes a folder. Only allowed when the folder is empty.',
      inputSchema: { path: notePath },
      annotations: { destructiveHint: true },
    },
    ({ path }) =>
      run(async () => {
        await client().rmdir(path)
        return text(`deleted folder ${path}`)
      })
  )

  server.registerTool(
    'search_notes',
    {
      _meta: authMetadata,
      title: 'Search notes',
      description:
        'Case-insensitive search over note contents and file names. Returns matching paths with line numbers. Works on end-to-end encrypted vaults too (slower — notes are decrypted one by one).',
      inputSchema: { query: z.string().min(1) },
      annotations: { readOnlyHint: true },
    },
    ({ query }) => run(async () => json(await session().search(query)))
  )

  server.registerTool(
    'whoami',
    {
      _meta: authMetadata,
      title: 'Show the authenticated account',
      description: 'Returns the account email, key id, server URL, server version and vault mode (none, end-to-end or server-managed) this MCP server is authenticated as.',
      annotations: { readOnlyHint: true },
    },
    () =>
      run(async () => {
        const { email, keyId, apiUrl, serverVersion } = await client().whoami()
        return json({ email, keyId, apiUrl, serverVersion, ...(await session().vaultSummary()) })
      })
  )

  registerTodoTools(server, session, authMetadata, { run, text, json })
}
