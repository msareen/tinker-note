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

/** Where `reorder_note` puts an item: an end of its folder, a 1-based position, or next to a sibling. */
export type ReorderTarget =
  | { position: 'top' | 'bottom' | number }
  | { before: string }
  | { after: string }

/**
 * Finds the folder holding `itemPath` and that folder's children, in the order
 * the server returned them, which is the sidebar's manual order (saved order
 * first, unknown names alphabetically after). `null` when the path isn't in the tree.
 */
export function findSiblings(tree: TreeNode[], itemPath: string): { folder: string; names: string[] } | null {
  const visit = (nodes: TreeNode[], folder: string): { folder: string; names: string[] } | null => {
    if (nodes.some((n) => n.path === itemPath)) return { folder, names: nodes.map((n) => n.name) }
    for (const n of nodes) {
      if (n.type === 'folder' && n.children?.length && itemPath.startsWith(n.path + '/')) {
        const found = visit(n.children, n.path)
        if (found) return found
      }
    }
    return null
  }
  return visit(tree, '')
}

const baseName = (p: string) => p.split('/').pop()!
const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')

/**
 * Returns `names` with `name` moved to `target`. Pure, so it is tested without a
 * server. Throws an `Error` whose message is meant for the model.
 */
export function reorderNames(names: string[], name: string, target: ReorderTarget, folder: string): string[] {
  if (!names.includes(name)) throw new Error(`"${name}" is not in ${folder || 'the vault root'}`)
  const rest = names.filter((n) => n !== name)
  let index: number
  if ('position' in target) {
    const p = target.position
    if (p === 'top') index = 0
    else if (p === 'bottom') index = rest.length
    else index = Math.min(Math.max(Math.floor(p), 1), rest.length + 1) - 1
  } else {
    const siblingPath = 'before' in target ? target.before : target.after
    if (parentOf(siblingPath) !== folder) {
      throw new Error(
        `"${siblingPath}" is not in the same folder as the item (${folder || 'vault root'}). reorder_note only changes the order inside one folder; use move_note to move it to another folder first.`
      )
    }
    const sibling = baseName(siblingPath)
    if (sibling === name) throw new Error('An item cannot be placed before or after itself')
    const at = rest.indexOf(sibling)
    if (at === -1) throw new Error(`No note or folder at "${siblingPath}"`)
    index = 'before' in target ? at : at + 1
  }
  return [...rest.slice(0, index), name, ...rest.slice(index)]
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
        return text(`${created ? 'created' : 'updated'} ${path}`)
      })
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
        const item = normalizeFolder(path)
        const given = [position !== undefined, before !== undefined, after !== undefined].filter(Boolean).length
        if (given !== 1) return text('Give exactly one of position, before or after.', true)
        const target: ReorderTarget =
          position !== undefined
            ? { position }
            : before !== undefined
              ? { before: normalizeFolder(before) }
              : { after: normalizeFolder(after!) }

        const siblings = findSiblings((await client().listTree()).tree ?? [], item)
        if (!siblings) return text(`No note or folder at "${item}"`, true)
        let order: string[]
        try {
          order = reorderNames(siblings.names, baseName(item), target, siblings.folder)
        } catch (err) {
          return text((err as Error).message, true)
        }
        await client().setFolderOrder(siblings.folder, order)
        const where = siblings.folder || 'vault root'
        const n = order.indexOf(baseName(item)) + 1
        return text(`moved ${item} to position ${n} in ${where}\n${order.map((name, i) => `${i + 1}. ${name}`).join('\n')}`)
      })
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
}
