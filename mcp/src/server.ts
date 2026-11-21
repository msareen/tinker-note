/**
 * Standalone MCP server for a tinker-note vault.
 *
 * - Transport: MCP Streamable HTTP, stateless (a fresh McpServer + transport
 *   per request, so there is no session store and each request can carry its
 *   own credential).
 * - Endpoint: `POST /mcp`. Runs as its own process on its own port; the public
 *   `/mcp` path is mapped to it at the edge (e.g. `tailscale funnel --set-path`).
 *   The Next.js app never serves or proxies it.
 * - Auth: `Authorization: Bearer tnk_…` on every request (the caller's own API
 *   key). The header is never logged and no query-string token is accepted.
 *
 * Env:
 *   MCP_PORT        listen port (default 3100)
 *   MCP_HOST        bind address (default 127.0.0.1 — put TLS termination in front)
 *   TINKER_API_URL  base URL of the tinker-note app (default http://127.0.0.1:3000).
 *                   Always used instead of the URL packed in the token (SSRF guard).
 *   MCP_ALLOW_INSECURE=1  required to bind a non-loopback address (the server can't tell a
 *                   trusted proxy from a client there); disables the HTTPS check entirely
 */
import './env.js' // must run before the constants below read process.env
import fs from 'node:fs'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { createClient, TinkerApiError, TinkerConfigError } from '../../connected-lib/src/api.js'
import { VaultSession } from '../../connected-lib/src/vault.js'
import { extractBearer, configFromToken } from './auth.js'
import { registerTools } from './tools.js'

// `||`, not `??`: an empty `MCP_PORT=` line must mean "default", not port 0.
const PORT = Number(process.env.MCP_PORT || 3100)
const HOST = process.env.MCP_HOST || '127.0.0.1'
const API_URL = (process.env.TINKER_API_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '')
const ALLOW_INSECURE = process.env.MCP_ALLOW_INSECURE === '1'
const MAX_BODY_BYTES = 10 * 1024 * 1024 // a note write carries the whole note
const IS_LOOPBACK_BIND = HOST === '127.0.0.1' || HOST === '::1' || HOST === 'localhost'

/** Read from package.json (one level above both src/ and the bundled dist/) so it can't drift. */
const VERSION: string = (() => {
  try {
    return JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf-8')).version ?? '0.0.0'
  } catch {
    return '0.0.0'
  }
})()

if (!IS_LOOPBACK_BIND && !ALLOW_INSECURE) {
  // On a public bind, X-Forwarded-Proto could come straight from a client, so the
  // HTTPS check below would be spoofable. Refuse to start rather than run unsafely.
  console.error(
    `[mcp] refusing to bind ${HOST}: bind 127.0.0.1 behind a TLS-terminating proxy, or set MCP_ALLOW_INSECURE=1 if a trusted proxy reaches this address`
  )
  process.exit(1)
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers })
  res.end(JSON.stringify(body))
}

const rpcError = (message: string, code = -32000) => ({ jsonrpc: '2.0', error: { code, message }, id: null })

function unauthorized(res: ServerResponse, message: string) {
  sendJson(res, 401, rpcError(message), { 'WWW-Authenticate': 'Bearer realm="tinkernote"' })
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('Request body too large'), { status: 413 })
    chunks.push(chunk as Buffer)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf-8'))
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), { status: 400 })
  }
}

/** fetch() failures (DNS, refused/reset connection) — Node: TypeError "fetch failed" + cause; Bun: "Unable to connect". */
function isNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const cause = (err as { cause?: { code?: string; message?: string } }).cause
  const haystack = `${err.message} ${(err as { code?: string }).code ?? ''} ${cause?.code ?? ''} ${cause?.message ?? ''}`
  return /fetch failed|unable to connect|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ConnectionRefused/i.test(haystack)
}

/** True when the JSON-RPC payload (single or batch) contains an `initialize` request. */
function isInitialize(body: unknown): boolean {
  const msgs = Array.isArray(body) ? body : [body]
  return msgs.some((m) => (m as { method?: string } | null)?.method === 'initialize')
}

async function handleMcp(req: IncomingMessage, res: ServerResponse) {
  // The bearer token is a full credential: refuse it when the proxy in front says the
  // client connected over plain HTTP. (Bound to loopback, only a local proxy can reach
  // us, so the header is trustworthy; a non-loopback bind requires MCP_ALLOW_INSECURE.)
  const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase()
  if (!ALLOW_INSECURE && forwardedProto && forwardedProto !== 'https') {
    return sendJson(res, 403, rpcError('HTTPS is required'))
  }

  if (req.method !== 'POST') {
    // Stateless server: no standalone SSE stream and no session to terminate.
    return sendJson(res, 405, rpcError('Method not allowed'), { Allow: 'POST' })
  }

  const token = extractBearer(req)
  if (!token) return unauthorized(res, 'Missing bearer token')

  let client
  try {
    client = createClient(configFromToken(token, API_URL))
  } catch (err) {
    if (err instanceof TinkerConfigError) return unauthorized(res, 'Invalid API key')
    throw err
  }

  let body: unknown
  try {
    body = await readBody(req)
  } catch (err) {
    return sendJson(res, (err as { status?: number }).status ?? 400, rpcError((err as Error).message))
  }

  // A malformed-but-decodable token still has to be rejected up front, not on the first tool call.
  if (isInitialize(body)) {
    try {
      await client.whoami()
    } catch (err) {
      // Upstream unavailable (timeout, network, 5xx) is a 502; anything else — the server
      // rejecting the key, or the key failing locally while signing — is the caller's key.
      const upstreamDown = err instanceof TinkerApiError ? err.status === 408 || err.status >= 500 : isNetworkError(err)
      if (upstreamDown) return sendJson(res, 502, rpcError('Could not reach the tinker-note server'))
      return unauthorized(res, 'API key rejected by the tinker-note server')
    }
  }

  const mcp = new McpServer({ name: 'tinker-note', version: VERSION })
  registerTools(mcp, new VaultSession(client))
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
  res.on('close', () => {
    void transport.close()
    void mcp.close()
  })
  await mcp.connect(transport)
  await transport.handleRequest(req, res, body)
}

const server = http.createServer((req, res) => {
  const pathname = (req.url ?? '/').split('?')[0]
  const done = (err: unknown) => {
    // Log the failure class only — never request headers or bodies.
    console.error(`[mcp] ${req.method} ${pathname} failed: ${(err as Error).message}`)
    if (!res.headersSent) sendJson(res, 500, rpcError('Internal server error', -32603))
  }

  if (pathname === '/health') return sendJson(res, 200, { ok: true })
  // `/` is accepted too: a path-mapping reverse proxy (e.g. `tailscale funnel --set-path /mcp`)
  // may strip the `/mcp` prefix before forwarding.
  if (pathname !== '/mcp' && pathname !== '/') return sendJson(res, 404, { error: 'Not found' })
  handleMcp(req, res).catch(done)
})

server.listen(PORT, HOST, () => {
  console.log(`[mcp] tinker-note MCP listening on http://${HOST}:${PORT}/mcp (API: ${API_URL})`)
})

for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => server.close(() => process.exit(0)))
