import { readAppState } from '@/lib/appState'
import { readVault } from '@/lib/vaultStore'

/**
 * Whether an account may be reached through the remote MCP endpoint (`/mcp`).
 *
 * Remote MCP means a server-side process handles the account's notes, so it is
 * only offered where the server is already allowed to read them: a vault the
 * user made **server-managed**, or no vault at all. A zero-knowledge vault is
 * never served remotely — the reason the original remote MCP server was
 * removed still holds for it — whatever the setting says. On top of that the
 * user must have switched it on (Settings → Connect coding agents).
 */
export type RemoteMcpStatus =
  | { allowed: true }
  | { allowed: false; reason: 'zero-knowledge' | 'disabled' }

export async function remoteMcpStatus(baseDir: string): Promise<RemoteMcpStatus> {
  const vault = await readVault(baseDir)
  if (vault && vault.access !== 'server-managed') return { allowed: false, reason: 'zero-knowledge' }
  const state = await readAppState(baseDir)
  if (!state.remoteMcpEnabled) return { allowed: false, reason: 'disabled' }
  return { allowed: true }
}

/**
 * Set by the remote MCP service (`tinkernote mcp --http`) on every request it
 * makes for a client. `requireAuth` then accepts only a `remote-mcp` key, so an
 * ordinary API key can't skip the remote-MCP switch and route allowlist just by
 * being sent to `/mcp`. Not a secret: the service is the party that would want
 * to leave it off, and it is our code.
 */
export const REMOTE_MCP_HEADER = 'x-tinker-remote-mcp'

export function remoteMcpRefusalMessage(reason: 'zero-knowledge' | 'disabled' | 'route' | 'not-remote-key'): string {
  switch (reason) {
    case 'not-remote-key':
      return (
        'Remote MCP only accepts a remote MCP key. Create one in Settings → Connect coding agents, ' +
        'and revoke this key if it was written into an agent config.'
      )
    case 'zero-knowledge':
      return (
        'Remote MCP is not available for an end-to-end encrypted vault: the server would have to decrypt it. ' +
        'Use the local `tinkernote mcp` instead, or make the vault server-managed in Settings → Vault Security.'
      )
    case 'disabled':
      return 'Remote MCP is switched off for this account. Turn it on in Settings → Connect coding agents.'
    case 'route':
      return 'A remote MCP key can only read and write notes; this request needs an ordinary API key or a browser session.'
  }
}
