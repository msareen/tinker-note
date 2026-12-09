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
    const headers = new Headers(request.headers)
    headers.delete('host')
    return fetch(`${target}${url.pathname}${url.search}`, {
      method: request.method,
      headers,
      body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
      // @ts-expect-error `duplex` is required to stream a request body in Node/Bun
      duplex: 'half',
      redirect: 'manual',
    }).catch(
      () => new Response(JSON.stringify({ error: 'MCP service unavailable' }), { status: 502, headers: { 'content-type': 'application/json' } }),
    )
  }
}
