import fs from 'fs/promises'
import path from 'path'
import { requestHeaders } from '@/lib/requestContext'
import { findApiKeyById } from '@/lib/apiKeyStore'

/**
 * Per-user activity log.
 *
 * Every mutating request appends one entry to `.audit.json` in the user's own
 * vault, recording what changed and which credential did it. Entries older
 * than the retention window are dropped on the next read or write, so the file
 * is self-bounding — there is no separate cleanup job.
 *
 * This is deliberately a *change* log, not a request log: reads are not
 * recorded (they are in the server logs via `logApi`), and content is never
 * captured — only paths.
 */

const AUDIT_FILE = '.audit.json'

/** Default retention window, in days, when `AUDIT_RETENTION_DAYS` is unset. */
export const DEFAULT_AUDIT_RETENTION_DAYS = 15

/**
 * The system-wide retention window in days, from `AUDIT_RETENTION_DAYS`.
 * Governs both audit entries and the tombstones of revoked/expired API keys.
 * Invalid or non-positive values fall back to the default.
 */
export function auditRetentionDays(): number {
  const raw = process.env.AUDIT_RETENTION_DAYS
  if (!raw) return DEFAULT_AUDIT_RETENTION_DAYS
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_AUDIT_RETENTION_DAYS
  return Math.floor(n)
}

/** The oldest timestamp still inside the retention window, in epoch millis. */
export function auditCutoffMs(): number {
  return Date.now() - auditRetentionDays() * 24 * 60 * 60 * 1000
}

/** What kind of credential performed the action. */
/** `'local'` is legacy: written by the removed AUTH_DISABLED mode, still readable from old logs. */
export type AuditVia = 'session' | 'api-key' | 'local'

/** The mutations we record. Reads are not audited. */
export type AuditAction =
  | 'create'
  | 'update'
  | 'delete'
  | 'rename'
  | 'copy'
  | 'restore'
  | 'folder-create'
  | 'folder-delete'
  | 'media-upload'
  | 'media-delete'
  /** A plugin stored or removed a value (`path` is `.plugin-data/<plugin>/<key>.json`; never its content). */
  | 'plugin-data-write'
  | 'plugin-data-delete'
  /** The server opened a server-managed vault for this user (`POST /api/vault/unlock`). */
  | 'vault-unlock'
  /** The vault was switched between zero-knowledge and server-managed. `path` is the new mode. */
  | 'vault-access-change'
  /** The password was reset through an admin reset link. */
  | 'password-reset'
  /** A write to a hidden or traversing path was refused (`path` is what the client sent; never content). */
  | 'rejected-path'

export interface AuditEntry {
  ts: string // ISO-8601, of the most recent occurrence
  action: AuditAction
  path: string // vault-relative
  toPath?: string // destination, for rename/copy
  via: AuditVia
  keyId?: string // set when via === 'api-key'
  keyLabel?: string // best-effort label for that key
  count?: number // >1 when repeated identical actions were coalesced
  firstTs?: string // ISO-8601 of the earliest coalesced occurrence
}

/**
 * Repeated identical actions inside this window collapse into one entry.
 * Autosave fires a PUT every 30s while a note is being edited, which would
 * otherwise bury everything else in the log.
 */
const COALESCE_WINDOW_MS = 5 * 60 * 1000

function auditPath(baseDir: string): string {
  return path.join(baseDir, AUDIT_FILE)
}

async function readRaw(baseDir: string): Promise<AuditEntry[]> {
  try {
    const parsed = JSON.parse(await fs.readFile(auditPath(baseDir), 'utf-8'))
    return Array.isArray(parsed) ? (parsed as AuditEntry[]) : []
  } catch {
    // Missing or corrupt file — an audit log is best-effort, never fatal.
    return []
  }
}

/** Drops entries older than the retention window. */
function prune(entries: AuditEntry[]): AuditEntry[] {
  const cutoff = auditCutoffMs()
  return entries.filter((e) => {
    const t = Date.parse(e?.ts ?? '')
    return Number.isFinite(t) && t >= cutoff
  })
}

/**
 * Identifies the credential behind the current request. The bearer assertion
 * has already been verified by `requireAuth` at this point, so the `kid` is
 * read straight off the JWT header for labelling.
 */
async function detectVia(): Promise<Pick<AuditEntry, 'via' | 'keyId' | 'keyLabel'>> {
  let authHeader: string | null = null
  try {
    authHeader = (await requestHeaders()).get('authorization')
  } catch {
    return { via: 'session' }
  }
  if (!authHeader?.startsWith('Bearer ')) return { via: 'session' }

  try {
    const headerB64 = authHeader.slice('Bearer '.length).trim().split('.')[0]
    const kid = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf-8'))?.kid
    if (typeof kid !== 'string' || !kid) return { via: 'api-key' }
    const rec = await findApiKeyById(kid)
    return { via: 'api-key', keyId: kid, keyLabel: rec?.label }
  } catch {
    return { via: 'api-key' }
  }
}

/**
 * Appends one entry to the user's audit log, coalescing repeats and pruning
 * expired ones in the same write. Never throws — a failed audit write must not
 * fail the request that triggered it.
 */
export async function logAudit(
  baseDir: string,
  action: AuditAction,
  entryPath: string,
  toPath?: string
): Promise<void> {
  try {
    const via = await detectVia()
    const entries = prune(await readRaw(baseDir))
    const now = Date.now()
    const last = entries[entries.length - 1]

    if (
      last &&
      last.action === action &&
      last.path === entryPath &&
      last.toPath === toPath &&
      last.via === via.via &&
      last.keyId === via.keyId &&
      now - Date.parse(last.ts) < COALESCE_WINDOW_MS
    ) {
      last.firstTs = last.firstTs ?? last.ts
      last.ts = new Date(now).toISOString()
      last.count = (last.count ?? 1) + 1
    } else {
      entries.push({
        ts: new Date(now).toISOString(),
        action,
        path: entryPath,
        ...(toPath ? { toPath } : {}),
        ...via,
      })
    }

    await fs.writeFile(auditPath(baseDir), JSON.stringify(entries, null, 2), 'utf-8')
  } catch {
    /* non-fatal */
  }
}

/**
 * Returns the user's audit entries inside the retention window, newest first,
 * rewriting the file if anything aged out since the last write.
 */
export async function readAudit(baseDir: string, limit?: number): Promise<AuditEntry[]> {
  const entries = await readRaw(baseDir)
  const kept = prune(entries)
  if (kept.length !== entries.length) {
    try {
      await fs.writeFile(auditPath(baseDir), JSON.stringify(kept, null, 2), 'utf-8')
    } catch {
      /* non-fatal */
    }
  }
  const newestFirst = [...kept].reverse()
  return typeof limit === 'number' && limit > 0 ? newestFirst.slice(0, limit) : newestFirst
}
