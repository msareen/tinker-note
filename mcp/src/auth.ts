/**
 * Per-request authentication for the MCP endpoint.
 *
 * The caller's own `tnk_…` API key arrives as `Authorization: Bearer <token>`.
 * The server stores nothing: it decodes the token into a {@link Config} and
 * builds a fresh client for that single request.
 *
 * The token also embeds the API URL it was minted for. A public endpoint must
 * NOT trust that (a crafted token could aim this server at an internal host —
 * SSRF), so the API base URL always comes from the operator's own config and
 * the token's URL is discarded.
 */
import type { IncomingMessage } from 'node:http'
import { decodeTinkerToken, TinkerConfigError, type Config } from '../../connected-lib/src/api.js'

/** Returns the bearer token from the `Authorization` header, or null if absent/malformed. Never logged. */
export function extractBearer(req: IncomingMessage): string | null {
  const header = req.headers.authorization
  if (typeof header !== 'string') return null
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim())
  return match ? match[1] : null
}

/**
 * Decodes `token` and pins its API URL to `apiUrl`.
 * @throws {TinkerConfigError} if the token is malformed.
 */
export function configFromToken(token: string, apiUrl: string): Config {
  let cfg: Config
  try {
    cfg = decodeTinkerToken(token)
  } catch (err) {
    // Any decode failure is a bad credential (401), never a server error.
    if (err instanceof TinkerConfigError) throw err
    throw new TinkerConfigError('API key is malformed')
  }
  return { ...cfg, apiUrl }
}

export { TinkerConfigError }
