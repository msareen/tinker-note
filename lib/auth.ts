import { createHash, hkdfSync, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { EncryptJWT, jwtDecrypt } from 'jose'
import { getUserByEmail } from '@/lib/fileSystem'
import { verifyAndTrack } from '@/lib/authStore'
import { parseCookieHeader, requestCookies } from '@/lib/requestContext'
import type { Session } from '@/types/session'

/**
 * Framework-free session layer.
 *
 * Replaces `next-auth@4` while keeping every observable behaviour:
 *   - the session is the *same* cookie next-auth v4 issued: a `dir`/`A256GCM`
 *     JWE keyed by HKDF-SHA256 of `NEXTAUTH_SECRET`, named
 *     `next-auth.session-token` (`__Secure-` prefixed under https), so a user
 *     signed in before the migration stays signed in, and rolling back to the
 *     Next build needs no re-login;
 *   - the `/api/auth/*` wire protocol (csrf token cookie, `callback/credentials`
 *     with `json=true`, error codes in the returned `url`) is unchanged, so
 *     the CLI, the API tests and the Gherkin recipes keep working;
 *   - `NEXTAUTH_SECRET` also keys the recovery challenges and decoy salts, so
 *     it must keep its value across the migration.
 *
 * The HTTP endpoints live in `server/auth.ts`; this module is the logic.
 */

export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60

export interface SessionToken {
  name?: string | null
  email?: string | null
  picture?: string | null
  sub?: string
  isAdmin?: boolean
  [key: string]: unknown
}

export function authSecret(): string {
  const secret = process.env.NEXTAUTH_SECRET ?? process.env.AUTH_SECRET
  if (!secret) throw new Error('NEXTAUTH_SECRET is not set')
  return secret
}

/** True when the app is served over https, which switches on `__Secure-`/`__Host-` cookie names. */
export function useSecureCookies(): boolean {
  return (process.env.NEXTAUTH_URL ?? '').startsWith('https://')
}

export function sessionCookieName(): string {
  return `${useSecureCookies() ? '__Secure-' : ''}next-auth.session-token`
}
export function csrfCookieName(): string {
  return `${useSecureCookies() ? '__Host-' : ''}next-auth.csrf-token`
}
export function callbackUrlCookieName(): string {
  return `${useSecureCookies() ? '__Secure-' : ''}next-auth.callback-url`
}

function encryptionKey(): Uint8Array {
  // Same derivation next-auth v4 uses (info string and empty salt included).
  return new Uint8Array(
    hkdfSync('sha256', authSecret(), '', 'NextAuth.js Generated Encryption Key', 32),
  )
}

export async function encodeSessionToken(
  token: SessionToken,
  maxAgeSeconds = SESSION_MAX_AGE_SECONDS,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  return new EncryptJWT(token as Record<string, unknown>)
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setIssuedAt()
    .setExpirationTime(now + maxAgeSeconds)
    .setJti(randomUUID())
    .encrypt(encryptionKey())
}

export async function decodeSessionToken(raw: string | undefined | null): Promise<SessionToken | null> {
  if (!raw) return null
  try {
    const { payload } = await jwtDecrypt(raw, encryptionKey(), { clockTolerance: 15 })
    return payload as SessionToken
  } catch {
    return null
  }
}

/**
 * The session JWT out of a cookie jar. Handles next-auth's chunking
 * (`<name>.0`, `<name>.1`, … when a token exceeded 4 KB).
 */
export function sessionTokenFromCookies(jar: Map<string, string>): string {
  const name = sessionCookieName()
  const chunks: [number, string][] = []
  for (const [key, value] of jar) {
    if (!key.startsWith(name)) continue
    const suffix = key.slice(name.length)
    if (suffix === '') chunks.push([0, value])
    else if (/^\.\d+$/.test(suffix)) chunks.push([Number(suffix.slice(1)), value])
  }
  chunks.sort((a, b) => a[0] - b[0])
  return chunks.map(([, v]) => v).join('')
}

/** Names of every session cookie chunk present, so a sign-out can clear them all. */
export function sessionCookieNamesIn(jar: Map<string, string>): string[] {
  const name = sessionCookieName()
  return [...jar.keys()].filter((k) => k === name || (k.startsWith(`${name}.`) && /^\.\d+$/.test(k.slice(name.length))))
}

/** Re-derives the fields that must reflect *current* config (not the sign-in moment's). */
export function enrichToken(token: SessionToken, user?: { email?: string | null; name?: string | null }): SessionToken {
  const email = user?.email
  const name = user?.name
  if (email) token.email = email
  if (name) token.name = name
  // Recomputed on every request (not just sign-in) so ADMIN_EMAIL changes
  // apply to existing sessions.
  const adminEmail = process.env.ADMIN_EMAIL?.toLowerCase()
  token.isAdmin = !!adminEmail && String(token.email ?? '').toLowerCase() === adminEmail
  return token
}

export function sessionFromToken(token: SessionToken, expiresMs = Date.now() + SESSION_MAX_AGE_SECONDS * 1000): Session {
  return {
    user: {
      name: token.name ?? undefined,
      email: token.email ?? undefined,
      image: token.picture ?? undefined,
      isAdmin: token.isAdmin === true,
    },
    expires: new Date(expiresMs).toISOString(),
  }
}

/** The epoch a token was issued under (cookies from before epochs existed are 0). */
export function tokenEpoch(token: SessionToken): number {
  return typeof token.epoch === 'number' && Number.isFinite(token.epoch) ? token.epoch : 0
}

/** The epoch to stamp on a session issued to `email` now. */
export async function currentEpochFor(email: string | null | undefined): Promise<number> {
  if (!email) return 0
  try {
    return (await getUserByEmail(email))?.sessionEpoch ?? 0
  } catch {
    return 0
  }
}

/**
 * Like {@link decodeSessionToken}, but also null when the user has signed out
 * everywhere (or changed their password) since the cookie was issued. A user
 * not in `.users.json` yet (a fresh Google sign-up) has no epoch to compare.
 */
export async function decodeCurrentSessionToken(raw: string | undefined | null): Promise<SessionToken | null> {
  const token = await decodeSessionToken(raw)
  if (!token) return null
  if (typeof token.email !== 'string' || !token.email) return token
  try {
    const user = await getUserByEmail(token.email)
    if (user && (user.sessionEpoch ?? 0) !== tokenEpoch(token)) return null
    // The name as `.users.json` has it now, so a rename (or a name that was
    // never put in the cookie) shows without signing in again.
    const name = user ? userDisplayName(user) : null
    if (name) token.name = name
  } catch {
    return null // can't tell: fail closed
  }
  return token
}

/** The session for a raw `Cookie` header (null when absent, expired, forged or signed out). */
export async function sessionFromCookieHeader(cookieHeader: string | null | undefined): Promise<Session | null> {
  const token = await decodeCurrentSessionToken(sessionTokenFromCookies(parseCookieHeader(cookieHeader)))
  if (!token) return null
  return sessionFromToken(enrichToken(token))
}

/** The signed-in session of the request being handled, or null. */
export async function getSession(): Promise<Session | null> {
  const token = await decodeCurrentSessionToken(sessionTokenFromCookies(await requestCookies()))
  if (!token) return null
  return sessionFromToken(enrichToken(token))
}

// ── Credentials sign-in ───────────────────────────────────────────────────────

/**
 * Email/password accounts. `authProof` — never the Vault Password itself — is
 * an HKDF output the client derives; see `lib/crypto/keyring.ts#deriveLoginCredential`
 * for why the server verifying it can't derive the key that decrypts the vault.
 */
export async function authorizeCredentials(
  rawEmail: unknown,
  authProof: unknown,
  ip?: string,
): Promise<{ id: string; email: string; name: string | null } | null> {
  const email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : ''
  if (!email || typeof authProof !== 'string' || !authProof) return null

  const result = await verifyAndTrack(email, authProof, ip)
  if (!result.ok) return null

  const user = await getUserByEmail(email)
  if (!user) return null // authProof matched but the account entry is gone — treat as no such user

  return { id: email, email, name: userDisplayName(user) }
}

/** The name to show for an account: `name`, or the older `displayName` some entries carry instead. */
export function userDisplayName(user: { name?: string; displayName?: string }): string | null {
  return user.name?.trim() || user.displayName?.trim() || null
}

/**
 * Absolute URL for a redirect the sign-in gate returns. The browser-side
 * `signIn(..., { redirect: false })` runs `new URL(url)` with no base, which
 * throws on a relative path, so these must be absolute.
 */
function authRedirect(path: string): string {
  const base = (process.env.NEXTAUTH_URL ?? '').replace(/\/+$/, '')
  return `${base}${path}`
}

/**
 * The sign-in gate, shared by Google and credentials. `true` = allow; a string
 * = redirect there instead (no session is issued); `false` = AccessDenied.
 */
export async function signInGate(emailRaw: string | null | undefined): Promise<true | string | false> {
  const email = emailRaw?.toLowerCase()
  if (!email) return false

  try {
    const dbUser = await getUserByEmail(email)

    // New user — allow session issuance so they can complete the signup form.
    // (Not reachable for credentials: authorize() already required an existing
    // .auth.json record, which registration always creates alongside the
    // .users.json entry in the same call.)
    if (!dbUser) return true

    if (dbUser.approval === 'approved') return true
    if (dbUser.approval === 'pending') return authRedirect('/login?error=PendingApproval')
    if (dbUser.approval === 'rejected') return authRedirect('/login?error=Rejected')

    return authRedirect('/login?error=AccessDenied')
  } catch {
    return authRedirect('/login?error=AccessDenied')
  }
}

// ── CSRF (double-submit cookie, next-auth's scheme) ───────────────────────────

function csrfHash(token: string): string {
  return createHash('sha256').update(`${token}${authSecret()}`).digest('hex')
}

/** Validates the `<token>|<hash>` cookie; returns the token if it is genuine. */
export function readCsrfCookie(value: string | undefined): string | null {
  if (!value) return null
  const [token, hash] = value.split('|')
  if (!token || !hash) return null
  const expected = Buffer.from(csrfHash(token))
  const given = Buffer.from(hash)
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null
  return token
}

export function newCsrf(): { token: string; cookie: string } {
  const token = randomBytes(32).toString('hex')
  return { token, cookie: `${token}|${csrfHash(token)}` }
}
