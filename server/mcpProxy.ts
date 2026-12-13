import { getAppOrigin } from '@/lib/appUrl'

// The MCP endpoint uses bearer credentials and never authenticates with cookies.
const MCP_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, MCP-Protocol-Version, MCP-Session-Id',
  'Access-Control-Expose-Headers': 'WWW-Authenticate, MCP-Protocol-Version, MCP-Session-Id',
}

/**
 * Remote MCP reverse proxy (design D6). When `MCP_PORT` is set *at start*,
 * `/mcp` and `/mcp/health` are forwarded to `tinkernote mcp --http` on this
 * host, so whatever already exposes the app (Cloudflare Tunnel, Tailscale
 * Funnel, LAN) exposes `/mcp` with the same TLS. Unset = no `/mcp` at all
 * (a plain 404). Unlike the old build-time Next rewrite, changing the port
 * needs a restart, not a rebuild.
 */
export function mcpProxy(): ((request: Request) => Promise<Response> | null) | null {
  const port = process.env.MCP_PORT
  if (!port || !/^\d+$/.test(port)) return null
  const target = `http://127.0.0.1:${port}`

  return (request: Request) => {
    const url = new URL(request.url)
    if (url.pathname !== '/mcp' && url.pathname !== '/mcp/health') return null
    if (url.pathname === '/mcp' && request.method === 'OPTIONS') {
      return Promise.resolve(new Response(null, { status: 204, headers: MCP_CORS }))
    }
    const headers = new Headers(request.headers)
    headers.delete('host')
    return fetch(`${target}${url.pathname}${url.search}`, {
      method: request.method,
      headers,
      body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
      // @ts-expect-error `duplex` is required to stream a request body in Node/Bun
      duplex: 'half',
      redirect: 'manual',
    }).then(
      (res) => url.pathname === '/mcp' ? withMcpHeaders(request, res) : res,
      () => new Response(JSON.stringify({ error: 'MCP service unavailable' }), { status: 502, headers: { ...MCP_CORS, 'content-type': 'application/json' } }),
    )
  }
}

/**
 * Where an MCP client finds the OAuth server for `/mcp` (RFC 9728). The MCP
 * service doesn't know its public address, so the app adds it to a 401 here.
 */
export function resourceMetadataUrl(request: Request): string {
  return `${getAppOrigin(request)}/.well-known/oauth-protected-resource/mcp`
}

/** `Bearer` or `Bearer error="…"` plus `resource_metadata="…"`. */
export function challengeWithMetadata(existing: string | null, metadataUrl: string): string {
  const base = (existing ?? '').trim()
  if (!base || /^Bearer\s*$/i.test(base)) return `Bearer resource_metadata="${metadataUrl}"`
  if (/resource_metadata=/i.test(base)) return base
  return `${base}, resource_metadata="${metadataUrl}"`
}

function withMcpHeaders(request: Request, res: Response): Response {
  const headers = new Headers(res.headers)
  for (const [name, value] of Object.entries(MCP_CORS)) headers.set(name, value)
  if (res.status === 401) {
    headers.set('www-authenticate', challengeWithMetadata(headers.get('www-authenticate'), resourceMetadataUrl(request)))
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}
