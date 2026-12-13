import { createHash, randomBytes, timingSafeEqual } from 'crypto'

/**
 * The pure parts of the OAuth server (no disk, no request): redirect-URI and
 * PKCE rules, the discovery documents, and the in-memory authorization codes.
 * The endpoints are `server/oauth.ts` and `server/api/oauth/`.
 *
 * This is the MCP authorization profile: OAuth 2.1 authorization-code flow with
 * mandatory PKCE (S256), dynamic client registration (RFC 7591), resource
 * indicators (RFC 8707), protected-resource metadata (RFC 9728) and
 * authorization-server metadata (RFC 8414).
 */

export const ACCESS_TOKEN_TTL_SEC = 60 * 60
export const REFRESH_IDLE_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const REFRESH_MAX_TTL_MS = 180 * 24 * 60 * 60 * 1000
export const CODE_TTL_MS = 60 * 1000
/** A rotated-out refresh token presented this soon after rotation is a racing retry, not theft. */
export const REFRESH_REUSE_GRACE_MS = 10 * 1000
export const SCOPE = 'mcp'

// ── redirect URIs ───────────────────────────────────────────────────────────

/** Schemes that can run script or read local data when navigated to. */
const FORBIDDEN_SCHEMES = new Set([
  'javascript', 'data', 'vbscript', 'file', 'blob', 'about', 'ftp', 'ws', 'wss', 'chrome', 'chrome-extension', 'view-source',
])

function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
}

/**
 * A redirect URI a client may register: `https`, `http` only to a loopback
 * address (a desktop app's local callback), or an app's own private scheme
 * (`cursor://…`). No fragment, no credentials, a bounded length.
 */
export function isAllowedRedirectUri(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2000) return false
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return false
  }
  if (u.hash || raw.includes('#') || u.username || u.password) return false
  const scheme = u.protocol.slice(0, -1).toLowerCase()
  if (scheme === 'https') return u.hostname.length > 0
  if (scheme === 'http') return isLoopbackHost(u.hostname)
  return !FORBIDDEN_SCHEMES.has(scheme) && /^[a-z][a-z0-9+.-]*$/.test(scheme)
}

/** Exact match, except that a loopback `http` redirect may differ in port (RFC 8252 §7.3). */
export function redirectUriMatches(registered: string[], requested: string): boolean {
  if (registered.includes(requested)) return true
  let want: URL
  try {
    want = new URL(requested)
  } catch {
    return false
  }
  if (want.protocol !== 'http:' || !isLoopbackHost(want.hostname)) return false
  return registered.some((r) => {
    try {
      const u = new URL(r)
      return u.protocol === 'http:' && u.hostname === want.hostname && u.pathname === want.pathname && u.search === want.search
    } catch {
      return false
    }
  })
}

// ── PKCE ────────────────────────────────────────────────────────────────────

const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/

export function isCodeChallenge(v: unknown): v is string {
  return typeof v === 'string' && CHALLENGE.test(v)
}

export function pkceVerifies(verifier: unknown, challenge: string): boolean {
  if (typeof verifier !== 'string' || !VERIFIER.test(verifier)) return false
  const computed = Buffer.from(createHash('sha256').update(verifier).digest('base64url'))
  const expected = Buffer.from(challenge)
  return computed.length === expected.length && timingSafeEqual(computed, expected)
}

// ── resource indicator ──────────────────────────────────────────────────────

export function mcpResource(origin: string): string {
  return `${origin}/mcp`
}

/** `resource` is optional; when given it must name this server's MCP endpoint (or its origin). */
export function resourceIsOurs(resource: unknown, origin: string): boolean {
  if (resource === undefined || resource === '') return true
  if (typeof resource !== 'string') return false
  const r = resource.replace(/\/+$/, '')
  return r === origin || r === mcpResource(origin)
}

// ── discovery documents ─────────────────────────────────────────────────────

export function protectedResourceMetadata(origin: string) {
  return {
    resource: mcpResource(origin),
    authorization_servers: [origin],
    bearer_methods_supported: ['header'],
    scopes_supported: [SCOPE],
    resource_name: 'Tinker Note',
  }
}

export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    scopes_supported: [SCOPE],
    authorization_response_iss_parameter_supported: true,
  }
}

// ── authorization codes ─────────────────────────────────────────────────────

export interface CodeEntry {
  clientId: string
  redirectUri: string
  codeChallenge: string
  email: string
  resource: string | undefined
  expiresAt: number
  /** Set once the code has been exchanged, to revoke that grant if it is replayed. */
  usedGrantId?: string
}

/**
 * Issued codes, by SHA-256 of the code. Memory only: a code lives 60 seconds
 * and a restart in that window just makes the user press Connect again. A
 * used code is kept for a while so a replay can revoke what it produced.
 */
const codes = new Map<string, CodeEntry>()
const MAX_CODES = 5000
const USED_CODE_MEMORY_MS = 10 * 60 * 1000

function codeKey(code: string): string {
  return createHash('sha256').update(code).digest('hex')
}

function sweepCodes(now: number): void {
  for (const [k, v] of codes) {
    const keepUntil = v.usedGrantId ? v.expiresAt + USED_CODE_MEMORY_MS : v.expiresAt
    if (keepUntil < now) codes.delete(k)
  }
  while (codes.size >= MAX_CODES) codes.delete(codes.keys().next().value as string)
}

export function issueCode(entry: Omit<CodeEntry, 'expiresAt' | 'usedGrantId'>): string {
  const now = Date.now()
  sweepCodes(now)
  const code = randomBytes(32).toString('base64url')
  codes.set(codeKey(code), { ...entry, expiresAt: now + CODE_TTL_MS })
  return code
}

export type CodeLookup =
  | { kind: 'ok'; entry: CodeEntry }
  | { kind: 'replayed'; grantId: string }
  | { kind: 'invalid' }

/** Looks a code up without consuming it (the caller checks the client and PKCE first). */
export function peekCode(code: string): CodeLookup {
  const entry = codes.get(codeKey(code))
  if (!entry) return { kind: 'invalid' }
  if (entry.usedGrantId) return { kind: 'replayed', grantId: entry.usedGrantId }
  if (entry.expiresAt < Date.now()) {
    codes.delete(codeKey(code))
    return { kind: 'invalid' }
  }
  return { kind: 'ok', entry }
}

/** Marks a code as spent. A code can only be spent once, whatever else happens. */
export function spendCode(code: string, grantId: string): boolean {
  const entry = codes.get(codeKey(code))
  if (!entry || entry.usedGrantId) return false
  entry.usedGrantId = grantId
  return true
}

/** A wrong attempt burns the code: a guessing client gets one try. */
export function burnCode(code: string): void {
  codes.delete(codeKey(code))
}

export function _resetCodesForTests(): void {
  codes.clear()
}

// ── helpers ─────────────────────────────────────────────────────────────────

/** A display name from an untrusted string: printable, trimmed, bounded. */
export function cleanClientName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Unnamed app'
  // eslint-disable-next-line no-control-regex
  const s = raw.replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g, '').trim().slice(0, 80)
  return s || 'Unnamed app'
}
