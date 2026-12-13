import fs from 'fs/promises'
import path from 'path'
import { deleteAuthRecord } from '@/lib/authStore'
import { getOrganizerDir, readUsers, writeUsers, type UserEntry } from '@/lib/fileSystem'

/**
 * Limits on open registration (S-09). Verifying an email needs a mail service
 * this app doesn't have, so admin approval stays the control; these keep a
 * stranger from filling the approval queue or the disk with abandoned accounts.
 */

const DAY_MS = 24 * 60 * 60_000

/** A pending registration nobody approved for this long is removed. */
export function pendingTtlDays(): number {
  const n = Number(process.env.PENDING_REGISTRATION_DAYS)
  return Number.isFinite(n) && n > 0 ? n : 14
}

/** New registrations accepted per rolling 24 hours, all visitors together. */
export function registrationDailyCap(): number {
  const n = Number(process.env.REGISTRATION_DAILY_CAP)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 25
}

/** What a never-approved password account's folder may hold for it to be safe to delete. */
const EMPTY_VAULT_FILES = new Set(['.vault.json', '.vault-tombstone.json'])

/**
 * Removes pending registrations older than {@link pendingTtlDays}: the
 * `.users.json` entry, the login record, and the folder **only if** it holds
 * nothing but the vault descriptor (a pending account can't have written a
 * note, but a folder with anything else in it is left for the admin).
 * Never touches `ADMIN_EMAIL` or an approved/rejected account.
 * Returns the emails removed.
 */
export async function expirePendingRegistrations(now = Date.now()): Promise<string[]> {
  const users = await readUsers()
  const cutoff = now - pendingTtlDays() * DAY_MS
  const adminEmail = process.env.ADMIN_EMAIL?.toLowerCase()
  const expired = (u: UserEntry) =>
    u.approval === 'pending' &&
    u.email?.toLowerCase() !== adminEmail &&
    !!u.registeredAt &&
    Date.parse(u.registeredAt) < cutoff
  const stale = users.filter(expired)
  if (stale.length === 0) return []

  await writeUsers(users.filter((u) => !expired(u)))

  const root = getOrganizerDir()
  for (const u of stale) {
    await deleteAuthRecord(u.email).catch(() => {})
    if (!u.folderName) continue
    const dir = path.resolve(root, u.folderName)
    if (!dir.startsWith(root + path.sep)) continue
    try {
      const entries = await fs.readdir(dir)
      if (entries.every((e) => EMPTY_VAULT_FILES.has(e))) await fs.rm(dir, { recursive: true, force: true })
    } catch {
      // No folder (a Google sign-up that never got one): nothing to remove.
    }
  }
  return stale.map((u) => u.email)
}

/** True when {@link registrationDailyCap} registrations were already accepted in the last 24 h. */
export function registrationsClosedToday(users: UserEntry[], now = Date.now()): boolean {
  const recent = users.filter((u) => u.registeredAt && Date.parse(u.registeredAt) > now - DAY_MS).length
  return recent >= registrationDailyCap()
}
