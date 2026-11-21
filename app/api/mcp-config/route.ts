import { NextResponse } from 'next/server'
import { requireAuth } from '@/lib/apiAuth'

/**
 * Where this deployment's MCP server is reachable, for Settings → MCP.
 *
 * The MCP server is a separate process (see `mcp/`), mapped to `/mcp` at the
 * edge rather than served by this app, so only the operator knows its public
 * URL — it comes from `MCP_PUBLIC_URL`. `url` is `null` when unset; the
 * client then falls back to `<current origin>/mcp`, which is right for the
 * usual single-hostname setup.
 *
 * Authenticated, and exposes nothing but the URL: no token, no vault data.
 */
export async function GET(): Promise<NextResponse> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth

  return NextResponse.json({ url: publicMcpUrl(process.env.MCP_PUBLIC_URL) })
}

/** The configured URL, or null if unset or not an absolute http(s) URL (so a typo falls back to `<origin>/mcp`). */
function publicMcpUrl(raw: string | undefined): string | null {
  const value = raw?.trim().replace(/\/+$/, '')
  if (!value) return null
  try {
    const { protocol } = new URL(value)
    return protocol === 'https:' || protocol === 'http:' ? value : null
  } catch {
    return null
  }
}
