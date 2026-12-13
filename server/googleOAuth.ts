/**
 * Google sign-in: the authorization-code flow with PKCE (S256), written out by
 * hand. It replaces `arctic`, which npm now marks as unsupported, and needs
 * nothing beyond `fetch` and WebCrypto.
 *
 * The ID token is only *decoded*, never signature-checked. That is safe here
 * because it arrives straight from Google's token endpoint over TLS in answer
 * to our own authenticated request (the same trust `arctic.decodeIdToken` made).
 */

const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token'

export interface GoogleProfile {
  email?: string
  /** Google sends a boolean; older tokens have been seen with the string "true". */
  email_verified?: boolean | string
  name?: string
  picture?: string
}

export interface GoogleOAuthConfig {
  clientId: string
  clientSecret: string
  redirectUri: string
}

function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url')
}

function randomToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)))
}

/** The anti-CSRF `state` value; echoed back by Google and compared with a cookie. */
export function generateState(): string {
  return randomToken()
}

/** The PKCE code verifier (43 base64url characters). */
export function generateCodeVerifier(): string {
  return randomToken()
}

async function codeChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return base64url(new Uint8Array(digest))
}

export async function createAuthorizationUrl(
  config: GoogleOAuthConfig,
  state: string,
  verifier: string,
  scopes: string[],
): Promise<URL> {
  const url = new URL(AUTH_ENDPOINT)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', config.clientId)
  url.searchParams.set('redirect_uri', config.redirectUri)
  url.searchParams.set('state', state)
  url.searchParams.set('scope', scopes.join(' '))
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('code_challenge', await codeChallenge(verifier))
  return url
}

/** Decode a JWT's payload without verifying it (see the file comment). */
export function decodeIdToken(idToken: string): GoogleProfile {
  const parts = idToken.split('.')
  if (parts.length !== 3) throw new Error('Malformed ID token')
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
  if (!payload || typeof payload !== 'object') throw new Error('Malformed ID token')
  return payload as GoogleProfile
}

/** Exchange the callback `code` for tokens and return the signed-in profile. */
export async function exchangeCodeForProfile(
  config: GoogleOAuthConfig,
  code: string,
  verifier: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GoogleProfile> {
  const res = await fetchImpl(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: config.redirectUri,
      code_verifier: verifier,
      client_id: config.clientId,
      client_secret: config.clientSecret,
    }),
  })
  if (!res.ok) throw new Error(`Google token exchange failed (${res.status})`)
  const data = (await res.json()) as { id_token?: unknown }
  if (typeof data.id_token !== 'string') throw new Error('Google returned no ID token')
  return decodeIdToken(data.id_token)
}
