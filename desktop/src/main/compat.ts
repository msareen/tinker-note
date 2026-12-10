import type { Credential } from './bearer'

/**
 * What the desktop app needs from a server, by the capability names `GET /api/version` reports.
 * A server missing one is not refused: the app says what will not work, instead of failing later
 * in some unrelated place. Every field of the response is optional on purpose: servers are
 * updated independently of the desktop app, so an old one simply has fewer of them.
 */
export const WANTED_FEATURES: Record<string, string> = {
  'server-hono': 'the current server (browser sign-in, folder import and the desktop app were built against it)',
  'e2ee-v1': 'end-to-end encrypted vaults',
}

export interface Compat {
  /** The server's app version, when it said. */
  version?: string
  /** Capability names this server lacks, with what they are for. */
  missing: { feature: string; purpose: string }[]
  /** The server could not be asked (offline, or it rejected the credential). */
  unknown: boolean
}

export async function checkServerCompat(doFetch: typeof fetch, serverUrl: string, cred: Credential | null): Promise<Compat> {
  try {
    const res = await doFetch(`${serverUrl}/api/version`, { headers: cred ? { authorization: `Bearer ${cred.assertion()}` } : {} })
    if (!res.ok) return { missing: [], unknown: true }
    const body = (await res.json()) as { version?: unknown; features?: unknown }
    const features = Array.isArray(body.features) ? body.features.filter((f): f is string => typeof f === 'string') : []
    return {
      version: typeof body.version === 'string' ? body.version : undefined,
      missing: Object.entries(WANTED_FEATURES).filter(([f]) => !features.includes(f)).map(([feature, purpose]) => ({ feature, purpose })),
      unknown: false,
    }
  } catch {
    return { missing: [], unknown: true }
  }
}

export function describeCompat(c: Compat): string | null {
  if (!c.missing.length) return null
  return `This server${c.version ? ` (${c.version})` : ''} is older than this app expects and does not support: ${c.missing.map((m) => m.purpose).join('; ')}. Update the server, or some features may not work.`
}
