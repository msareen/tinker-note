/**
 * `tinkernote mcp --http` — the same MCP tools over **Streamable HTTP**, for
 * running next to the tinker-note app as the remote `/mcp` endpoint.
 *
 * Only for vaults the server may read anyway: server-managed or not
 * encrypted. The app enforces that on every request (a `remote-mcp` key is
 * refused for a zero-knowledge vault, or when the user hasn't turned remote MCP
 * on — `lib/apiAuth.ts`); this process adds one more rule of its own: it
 * **refuses any token that carries an X25519 key** (`x`), because that key
 * opens a zero-knowledge vault and must never be sent to a server. Remote MCP
 * keys are minted without one.
 *
 * OAuth: web connectors (claude.ai, ChatGPT) get their `tnk_…` access token from
 * the app's OAuth endpoints (`server/oauth.ts`). This process only ever sees the
 * token; the app's `/mcp` proxy adds the `resource_metadata` pointer to a 401's
 * `WWW-Authenticate` so a client can find where to sign in.
 *
 * Each HTTP request carries its own credential, `Authorization: Bearer tnk_…`,
 * so one process serves every user, holding nothing of its own. Stateless
 * (no MCP sessions): every POST is a complete JSON-RPC exchange. The API calls
 * go to `--app-url` (default `http://127.0.0.1:3000`, the app on the same host)
 * rather than the URL inside the token, so traffic stays local.
 */
import http from 'node:http'
import crypto from 'node:crypto'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { createClient, decodeTinkerToken, TinkerConfigError } from '../../connected-lib/src/api.js'
import { VaultSession } from '../../connected-lib/src/vault.js'
import { registerTools } from './tools.js'

export interface HttpServerOptions {
  version: string
  host?: string
  port?: number
  appUrl?: string
}

const SESSION_TTL_MS = 10 * 60_000
const MAX_SESSIONS = 200
const MAX_BODY_BYTES = 4 * 1024 * 1024
/** Per key: requests per minute. The app's own limits still apply behind this. */
const RATE_PER_MINUTE = 240

/** Fixed one-minute windows per key id — enough to stop a runaway agent loop. */
class RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>()
  allow(id: string): boolean {
    const now = Date.now()
    const w = this.windows.get(id)
    if (!w || now - w.start >= 60_000) {
      if (this.windows.size > 10_000) this.windows.clear()
      this.windows.set(id, { start: now, count: 1 })
      return true
    }
    w.count++
    return w.count <= RATE_PER_MINUTE
  }
}

/** Thrown for a request whose credential this process won't use. */
export class RemoteCredentialError extends Error {}

/**
 * Turns a bearer token into a vault session bound to `appUrl`. Exported for
 * tests. Refuses tokens carrying an X25519 key (`x`).
 */
export function sessionForToken(token: string, appUrl: string): VaultSession {
  let cfg
  try {
    cfg = decodeTinkerToken(token)
  } catch (err) {
    throw new RemoteCredentialError(err instanceof TinkerConfigError ? err.message : 'Malformed API key')
  }
  // An OAuth access token states its own expiry. Refusing it here, as an HTTP
  // 401, is what tells an OAuth client to refresh; left to the app it would
  // surface as a failed tool call, which no client treats as "get a new token".
  if (cfg.expiresAt && cfg.expiresAt <= Date.now()) {
    throw new RemoteCredentialError('The access token has expired. Refresh it, or reconnect the app.')
  }
  if (cfg.x25519PrivateKey) {
    throw new RemoteCredentialError(
      'This key can decrypt an end-to-end vault, so it must never be sent to a server. ' +
        'Create a remote MCP key in Settings → Connect coding agents instead, and revoke this one if it was exposed.'
    )
  }
  return new VaultSession(createClient({ ...cfg, apiUrl: appUrl.replace(/\/+$/, ''), remoteMcp: true }))
}

/** Sessions cached per token for a few minutes, so a server unlock isn't repeated on every tool call. */
class SessionCache {
  private readonly map = new Map<string, { session: VaultSession; expiresAt: number }>()
  constructor(private readonly appUrl: string) {}

  get(token: string): VaultSession {
    const id = crypto.createHash('sha256').update(token).digest('hex')
    const now = Date.now()
    const hit = this.map.get(id)
    if (hit && hit.expiresAt > now) return hit.session
    if (hit) {
      hit.session.invalidate()
      this.map.delete(id)
    }
    // Throws for an expired OAuth access token, which the caller turns into a 401.
    const session = sessionForToken(token, this.appUrl)
    if (this.map.size >= MAX_SESSIONS) {
      for (const [k, v] of this.map) {
        if (v.expiresAt <= now || this.map.size >= MAX_SESSIONS) {
          v.session.invalidate()
          this.map.delete(k)
        }
        if (this.map.size < MAX_SESSIONS) break
      }
    }
    // Never outlive the token: once it expires the next request misses the cache
    // and gets the 401 that tells an OAuth client to refresh.
    const tokenExpiry = session.client.config.expiresAt ?? Infinity
    this.map.set(id, { session, expiresAt: Math.min(now + SESSION_TTL_MS, tokenExpiry) })
    return session
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers })
  res.end(JSON.stringify(body))
}

function jsonRpcError(res: http.ServerResponse, status: number, message: string, headers: Record<string, string> = {}) {
  sendJson(res, status, { jsonrpc: '2.0', error: { code: -32001, message }, id: null }, headers)
}

async function readBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > MAX_BODY_BYTES) throw new Error('Request body too large')
    chunks.push(chunk as Buffer)
  }
  const raw = Buffer.concat(chunks).toString('utf-8')
  return raw ? JSON.parse(raw) : undefined
}

/** Builds the request handler. Exported so tests can mount it on an ephemeral port. */
export function createMcpHttpHandler(opts: HttpServerOptions): http.RequestListener {
  const appUrl = opts.appUrl ?? 'http://127.0.0.1:3000'
  const sessions = new SessionCache(appUrl)
  const limiter = new RateLimiter()

  return async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname === '/health' || url.pathname === '/mcp/health') {
      return sendJson(res, 200, { ok: true, version: opts.version })
    }
    if (url.pathname !== '/mcp' && url.pathname !== '/') return sendJson(res, 404, { error: 'Not found' })
    const auth = req.headers.authorization ?? ''
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
    // Credentials before method: an OAuth client may probe with a GET, and only a
    // 401 (whose challenge the app's proxy extends with `resource_metadata`) tells
    // it to sign in. A bare 405 reads as "not an MCP server".
    if (!token.startsWith('tnk_') && req.method !== 'OPTIONS') {
      return jsonRpcError(res, 401, 'Missing API key: send "Authorization: Bearer tnk_…" (a remote MCP key).', {
        'WWW-Authenticate': 'Bearer',
      })
    }
    if (req.method !== 'POST') {
      // Stateless: no server-to-client stream and no sessions to delete.
      return jsonRpcError(res, 405, 'Method not allowed', { Allow: 'POST' })
    }

    if (!limiter.allow(crypto.createHash('sha256').update(token).digest('hex'))) {
      return jsonRpcError(res, 429, 'Too many requests for this key; slow down.', { 'Retry-After': '60' })
    }

    let session: VaultSession
    try {
      session = sessions.get(token)
    } catch (err) {
      return jsonRpcError(res, 401, err instanceof Error ? err.message : 'Invalid API key', {
        'WWW-Authenticate': 'Bearer error="invalid_token"',
      })
    }

    let body: unknown
    try {
      body = await readBody(req)
    } catch (err) {
      return jsonRpcError(res, 400, err instanceof Error ? err.message : 'Bad request')
    }

    const server = new McpServer({ name: 'tinker-note', version: opts.version })
    registerTools(server, () => session, ['mcp'])
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.on('close', () => {
      void transport.close()
      void server.close()
    })
    try {
      await server.connect(transport)
      await transport.handleRequest(req, res, body)
    } catch (err) {
      process.stderr.write(`[tinkernote mcp --http] ${err instanceof Error ? err.message : String(err)}\n`)
      if (!res.headersSent) jsonRpcError(res, 500, 'Internal error')
    }
  }
}

export async function runMcpHttpServer(opts: HttpServerOptions): Promise<void> {
  const host = opts.host ?? '127.0.0.1'
  const port = opts.port ?? 3100
  const server = http.createServer(createMcpHttpHandler(opts))
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => resolve())
  })
  process.stderr.write(
    `[tinkernote mcp --http] listening on http://${host}:${port}/mcp → app ${opts.appUrl ?? 'http://127.0.0.1:3000'}\n`
  )
  const shutdown = () => server.close(() => process.exit(0))
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}
