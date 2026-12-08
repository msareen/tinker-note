/**
 * `tinkernote mcp` — a local MCP server over stdio.
 *
 * MCP clients (Claude Code, Claude Desktop, Codex, Cursor, gemini-cli) spawn
 * this process themselves when they need it and stop it when they're done, so
 * nothing has to be started by hand or kept running in the background.
 * `tinkernote install` registers it with them.
 *
 * Zero-knowledge: credentials come from the same place as every other CLI
 * command (`TINKER_TOKEN`, then `~/.tinker-cli/config.env`), and an encrypted
 * vault is decrypted/encrypted here, on the user's machine. The tinker-note
 * server only ever sees envelopes — it never receives the key.
 *
 * stdout is the JSON-RPC channel: nothing else may be written to it. Diagnostics
 * go to stderr, which MCP clients surface in their logs.
 *
 * Loaded lazily by `tinker-note-cli.ts` (built as its own `dist/tinker-mcp.js`)
 * so ordinary CLI commands never load the MCP SDK.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createClient, loadConfigFromEnv } from '../../connected-lib/src/api.js'
import { VaultSession } from '../../connected-lib/src/vault.js'
import { registerTools } from './tools.js'

export async function runMcpServer(opts: { version: string }): Promise<void> {
  // One session for the life of the process, as for any CLI invocation. Built on
  // the first tool call and retried on the next one if config was missing, so a
  // user who runs `tinkernote auth` after the client started needn't restart it.
  let session: VaultSession | null = null
  const getSession = () => {
    if (!session) session = new VaultSession(createClient(loadConfigFromEnv()))
    return session
  }

  try {
    getSession()
  } catch (err) {
    process.stderr.write(
      `[tinkernote mcp] not configured yet (${err instanceof Error ? err.message : String(err)}); ` +
        'tools will report this until `tinkernote auth` is run\n'
    )
  }

  const server = new McpServer({ name: 'tinker-note', version: opts.version })
  registerTools(server, getSession)
  await server.connect(new StdioServerTransport())

  // The transport ends when the client closes stdin; exit with it.
  const shutdown = () => {
    void server.close().finally(() => process.exit(0))
  }
  process.stdin.on('end', shutdown)
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

export { runMcpHttpServer } from './http.js'
