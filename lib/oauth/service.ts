import crypto, { randomUUID } from 'crypto'
import { addApiKey, capApiKeyExpiry, deleteApiKeyRecord } from '@/lib/apiKeyStore'
import { encodeTinkerToken } from '@/lib/apiKeyToken'
import { getUserDataDir } from '@/lib/fileSystem'
import { remoteMcpStatus } from '@/lib/remoteMcp'
import {
  ACCESS_TOKEN_TTL_SEC,
  REFRESH_IDLE_TTL_MS,
  REFRESH_MAX_TTL_MS,
  REFRESH_REUSE_GRACE_MS,
  SCOPE,
  burnCode,
  isCodeChallenge,
  peekCode,
  pkceVerifies,
  redirectUriMatches,
  resourceIsOurs,
  spendCode,
} from './core'
import {
  createGrant,
  deleteGrant,
  findGrantByRefreshToken,
  getClient,
  getGrant,
  hashMatches,
  newSecret,
  sha256Hex,
  updateGrant,
  type OAuthClient,
  type OAuthGrant,
} from './store'

/** What the authorization endpoint was asked for, as the query string carried it. */
export interface AuthorizeParams {
  client_id?: string
  redirect_uri?: string
  response_type?: string
  code_challenge?: string
  code_challenge_method?: string
  state?: string
  scope?: string
  resource?: string
}

export const AUTHORIZE_PARAM_NAMES = [
  'client_id',
  'redirect_uri',
  'response_type',
  'code_challenge',
  'code_challenge_method',
  'state',
  'scope',
  'resource',
] as const

/** Picks the known parameters out of untrusted input, as bounded strings. */
export function pickAuthorizeParams(input: unknown): AuthorizeParams {
  const out: AuthorizeParams = {}
  if (!input || typeof input !== 'object') return out
  for (const name of AUTHORIZE_PARAM_NAMES) {
    const v = (input as Record<string, unknown>)[name]
    if (typeof v === 'string' && v.length <= 2100) out[name] = v
  }
  return out
}

export type AuthorizeCheck =
  | {
      ok: true
      client: OAuthClient
      redirectUri: string
      codeChallenge: string
      state: string | undefined
      resource: string | undefined
    }
  /** The client or its redirect URI can't be trusted: show an error, never redirect. */
  | { ok: false; fatal: string }
  /** The request is bad but its redirect URI is registered, so the client is told (RFC 6749 §4.1.2.1). */
  | { ok: false; redirectTo: string; error: string; description: string }

export function redirectWith(redirectUri: string, origin: string, params: Record<string, string | undefined>): string {
  const u = new URL(redirectUri)
  for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, v)
  u.searchParams.set('iss', origin)
  return u.toString()
}

export async function checkAuthorizeRequest(origin: string, p: AuthorizeParams): Promise<AuthorizeCheck> {
  if (!p.client_id) return { ok: false, fatal: 'The request has no client_id.' }
  const client = await getClient(p.client_id)
  if (!client) return { ok: false, fatal: 'This app is not registered with this server. Remove and re-add the connector.' }
  if (!p.redirect_uri || !redirectUriMatches(client.redirectUris, p.redirect_uri)) {
    return { ok: false, fatal: 'The app asked to return to an address it did not register.' }
  }
  const redirectUri = p.redirect_uri
  const fail = (error: string, description: string): AuthorizeCheck => ({
    ok: false,
    error,
    description,
    redirectTo: redirectWith(redirectUri, origin, { error, error_description: description, state: p.state }),
  })

  if (p.response_type !== 'code') return fail('unsupported_response_type', 'Only response_type=code is supported.')
  if (!isCodeChallenge(p.code_challenge) || p.code_challenge_method !== 'S256') {
    return fail('invalid_request', 'PKCE with code_challenge_method=S256 is required.')
  }
  if (!resourceIsOurs(p.resource, origin)) return fail('invalid_target', 'The requested resource is not served here.')
  return { ok: true, client, redirectUri, codeChallenge: p.code_challenge, state: p.state, resource: p.resource || undefined }
}

// ── access keys ─────────────────────────────────────────────────────────────

/**
 * Mints the short-lived access credential: a `remote-mcp` API key owned by the
 * grant, packed as the same `tnk_…` token the MCP service already accepts. The
 * app never needs to learn a new kind of bearer token — and the key can open
 * nothing but what a remote MCP key can (`lib/apiAuth.ts`).
 */
async function mintAccessKey(email: string, grantId: string, clientName: string, origin: string) {
  const id = randomUUID()
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  const now = Date.now()
  const expiresAtMs = now + ACCESS_TOKEN_TTL_SEC * 1000
  await addApiKey(
    email,
    {
      id,
      label: `Connected app: ${clientName}`.slice(0, 120),
      publicKey,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(expiresAtMs).toISOString(),
      scope: 'remote-mcp',
      grantId,
    },
    { link: false },
  )
  return { keyId: id, token: encodeTinkerToken({ apiUrl: origin, email, keyId: id, privateKey, expiresAtMs }) }
}

/** Ends a grant now: its refresh token is gone and both access keys stop working. */
export async function revokeGrant(grant: OAuthGrant): Promise<void> {
  // The caller's copy may predate a refresh that rotated in a new key, so take
  // the key ids from the record actually removed (read under the store lock) as
  // well. A refresh that mints a key and then finds the grant gone deletes that
  // key itself (`refresh`), which closes the remaining window.
  const removed = await deleteGrant(grant.id)
  const keyIds = new Set([grant.keyId, grant.prevKeyId, removed?.keyId, removed?.prevKeyId])
  for (const id of keyIds) if (id) await deleteApiKeyRecord(id)
}

// ── token endpoint ──────────────────────────────────────────────────────────

export interface TokenResult {
  status: number
  body: Record<string, unknown>
}

const err = (status: number, error: string, description: string): TokenResult => ({
  status,
  body: { error, error_description: description },
})

function tokenBody(accessToken: string, refreshToken: string): Record<string, unknown> {
  return {
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: ACCESS_TOKEN_TTL_SEC,
    refresh_token: refreshToken,
    scope: SCOPE,
  }
}

/** Refreshes of one process are handled one at a time, so two racing ones can't both rotate. */
let refreshQueue: Promise<unknown> = Promise.resolve()
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const next = refreshQueue.catch(() => {}).then(fn)
  refreshQueue = next.catch(() => {})
  return next
}

export interface ClientCredentials {
  id: string | undefined
  secret: string | undefined
}

async function authenticateClient(c: ClientCredentials): Promise<OAuthClient | null> {
  if (!c.id) return null
  const client = await getClient(c.id)
  if (!client) return null
  if (client.authMethod === 'none') return client
  if (!c.secret || !client.secretHash || !hashMatches(client.secretHash, sha256Hex(c.secret))) return null
  return client
}

export async function handleTokenRequest(origin: string, form: URLSearchParams, creds: ClientCredentials): Promise<TokenResult> {
  const client = await authenticateClient(creds)
  if (!client) return err(401, 'invalid_client', 'Unknown client or wrong client secret.')

  const grantType = form.get('grant_type')
  if (!resourceIsOurs(form.get('resource') ?? undefined, origin)) {
    return err(400, 'invalid_target', 'The requested resource is not served here.')
  }
  if (grantType === 'authorization_code') return exchangeCode(origin, client, form)
  if (grantType === 'refresh_token') return serialized(() => refresh(origin, client, form))
  return err(400, 'unsupported_grant_type', 'Use authorization_code or refresh_token.')
}

async function exchangeCode(origin: string, client: OAuthClient, form: URLSearchParams): Promise<TokenResult> {
  const code = form.get('code')
  const redirectUri = form.get('redirect_uri')
  const verifier = form.get('code_verifier')
  if (!code || !redirectUri || !verifier) {
    return err(400, 'invalid_request', 'code, redirect_uri and code_verifier are required.')
  }

  const found = peekCode(code)
  if (found.kind === 'replayed') {
    // A code used twice: someone else has it. Take back what it produced.
    const g = await getGrant(found.grantId)
    if (g) await revokeGrant(g)
    return err(400, 'invalid_grant', 'This code was already used.')
  }
  if (found.kind === 'invalid') return err(400, 'invalid_grant', 'The code is invalid or expired.')

  const { entry } = found
  if (entry.clientId !== client.id || entry.redirectUri !== redirectUri || !pkceVerifies(verifier, entry.codeChallenge)) {
    burnCode(code)
    return err(400, 'invalid_grant', 'The code does not match this request.')
  }

  const grantId = randomUUID()
  if (!spendCode(code, grantId)) return err(400, 'invalid_grant', 'This code was already used.')

  const dir = await getUserDataDir(entry.email)
  const status = await remoteMcpStatus(dir)
  if (!status.allowed && status.reason === 'zero-knowledge') {
    return err(400, 'invalid_grant', 'This vault is end-to-end encrypted, so it cannot be served to a remote app.')
  }

  const refreshToken = newSecret()
  const { keyId, token } = await mintAccessKey(entry.email, grantId, client.name, origin)
  const now = Date.now()
  await createGrant({
    id: grantId,
    clientId: client.id,
    email: entry.email,
    refreshHash: sha256Hex(refreshToken),
    keyId,
    createdAt: new Date(now).toISOString(),
    rotatedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + REFRESH_IDLE_TTL_MS).toISOString(),
    maxExpiresAt: new Date(now + REFRESH_MAX_TTL_MS).toISOString(),
  })
  return { status: 200, body: tokenBody(token, refreshToken) }
}

async function refresh(origin: string, client: OAuthClient, form: URLSearchParams): Promise<TokenResult> {
  const presented = form.get('refresh_token')
  if (!presented) return err(400, 'invalid_request', 'refresh_token is required.')

  const found = await findGrantByRefreshToken(presented)
  if (found.kind === 'unknown') return err(400, 'invalid_grant', 'The refresh token is invalid or expired.')
  const { grant } = found
  if (grant.clientId !== client.id) return err(400, 'invalid_grant', 'The refresh token is invalid or expired.')

  if (found.kind === 'reused') {
    // Just rotated: a client retrying a refresh whose answer it never got. Say no, keep the grant.
    if (Date.now() - Date.parse(grant.rotatedAt) < REFRESH_REUSE_GRACE_MS) {
      return err(400, 'invalid_grant', 'The refresh token was just replaced; use the newer one.')
    }
    // An old token turning up later means it leaked: end the grant for everyone holding it.
    await revokeGrant(grant)
    return err(400, 'invalid_grant', 'The refresh token was already used. The connection has been closed; connect again.')
  }

  const now = Date.now()
  if (Date.parse(grant.expiresAt) < now || Date.parse(grant.maxExpiresAt) < now) {
    await revokeGrant(grant)
    return err(400, 'invalid_grant', 'The connection expired. Connect again.')
  }

  const newRefresh = newSecret()
  const { keyId, token } = await mintAccessKey(grant.email, grant.id, client.name, origin)
  const ok = await updateGrant(grant.id, {
    refreshHash: sha256Hex(newRefresh),
    prevRefreshHash: grant.refreshHash,
    keyId,
    prevKeyId: grant.keyId,
    rotatedAt: new Date(now).toISOString(),
    expiresAt: new Date(Math.min(now + REFRESH_IDLE_TTL_MS, Date.parse(grant.maxExpiresAt))).toISOString(),
  })
  if (!ok) {
    // Disconnected while this was in flight.
    await deleteApiKeyRecord(keyId)
    return err(400, 'invalid_grant', 'The connection was closed.')
  }
  // The key before the one being replaced is no longer needed; the one being
  // replaced keeps working for a minute so a request already in flight finishes.
  if (grant.prevKeyId) await deleteApiKeyRecord(grant.prevKeyId)
  await capApiKeyExpiry(grant.keyId, now + 60_000)
  return { status: 200, body: tokenBody(token, newRefresh) }
}
