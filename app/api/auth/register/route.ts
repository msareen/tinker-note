import fs from 'fs/promises'
import path from 'path'
import { NextRequest, NextResponse } from 'next/server'
import { readUsers, writeUsers, getUserByEmail } from '@/lib/fileSystem'
import { updateVault, validateVaultInput } from '@/lib/vaultStore'
import { setAuthRecord } from '@/lib/authStore'
import { ServerVaultError, verifyServerCopy } from '@/lib/serverVault'
import { checkRateLimit, getClientIp } from '@/lib/rateLimit'
import { logApi, logError } from '@/lib/logger'
import type { AuthRegisterRequest, ErrorResponse, OkResponse } from '@/types/api'

const FOLDER_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function organizerRoot(): string {
  const dir = process.env.ORGANIZER_DIR
  if (!dir) throw new Error('ORGANIZER_DIR environment variable is not set')
  return path.resolve(dir)
}

/**
 * Registers a new email/password account: creates the `.users.json` entry,
 * the vault directory, `.vault.json`, and `.auth.json` in one call — a
 * password account is encrypted from birth, so unlike the Google signup
 * path (`POST /api/signup`, which only reserves `folderName` and leaves
 * directory creation to admin approval), this one has to create the
 * directory immediately: `.vault.json` needs somewhere to live before any
 * approval step runs.
 *
 * Unauthenticated by design — see `app/api/auth/salt/route.ts`'s comment on
 * why `/api/auth/*` reaches this route at all.
 *
 * @param request - `{ email, name?, folderName, authProof, vault }` — see
 *   {@link AuthRegisterRequest}.
 * @returns `{ ok: true }`. `400` on a malformed request, `409` if the email
 *   or folder name is already taken.
 */
export async function POST(request: NextRequest): Promise<NextResponse<OkResponse | ErrorResponse>> {
  const ip = getClientIp(request)
  if (!checkRateLimit(`register:ip:${ip}`, { maxAttempts: 10, windowMs: 60 * 60_000 })) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 })
  }

  const body = (await request.json().catch(() => null)) as Partial<AuthRegisterRequest> | null
  if (!body) return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  const name = typeof body.name === 'string' ? body.name.trim() : undefined
  const folderName = typeof body.folderName === 'string' ? body.folderName.trim().toLowerCase() : ''
  const authProof = typeof body.authProof === 'string' ? body.authProof : ''

  if (!EMAIL_PATTERN.test(email)) {
    return NextResponse.json({ error: 'A valid email is required' }, { status: 400 })
  }
  if (!FOLDER_NAME_PATTERN.test(folderName)) {
    return NextResponse.json(
      { error: 'Folder name must be 2–32 chars, lowercase letters/digits/dashes.' },
      { status: 400 },
    )
  }
  if (!authProof) {
    return NextResponse.json({ error: 'authProof required' }, { status: 400 })
  }
  const validated = validateVaultInput(body.vault)
  if ('error' in validated) {
    return NextResponse.json({ error: validated.error }, { status: 400 })
  }
  if (validated.value.kekSource !== 'login-password') {
    // Not a hard cryptographic requirement, but registering any other way
    // makes no sense: a fresh account has no session yet to fetch a separate
    // Vault Password against, and 'separate-password' with no second secret
    // supplied would just be an unwrapped-forever vault.
    return NextResponse.json({ error: "vault.kekSource must be 'login-password' for registration" }, { status: 400 })
  }

  // Chosen at sign-up: the vault arrives already server-managed. The server
  // copy must open for this email and hold the vault's real key.
  if (validated.value.access === 'server-managed') {
    try {
      verifyServerCopy(email, validated.value)
    } catch (err) {
      const code = err instanceof ServerVaultError ? err.code : 'invalid'
      return NextResponse.json({ error: `invalid server copy: ${code}` }, { status: 400 })
    }
  }

  if (!checkRateLimit(`register:email:${email}`, { maxAttempts: 5, windowMs: 60 * 60_000 })) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 })
  }

  try {
    if (await getUserByEmail(email)) {
      return NextResponse.json({ error: 'Account already exists for this email.' }, { status: 409 })
    }

    const users = await readUsers()
    if (users.some((u) => u.folderName?.toLowerCase() === folderName)) {
      return NextResponse.json({ error: 'That folder name is already taken.' }, { status: 409 })
    }

    const dirPath = path.join(organizerRoot(), folderName)
    try {
      const stat = await fs.stat(dirPath)
      if (stat.isDirectory()) {
        return NextResponse.json({ error: 'That folder name is already taken.' }, { status: 409 })
      }
    } catch {
      // ENOENT is the expected case — the folder doesn't exist yet.
    }

    logApi('POST', '/api/auth/register', email)

    // Directory + .vault.json first: if either of the next two writes fails,
    // there's an orphaned pending-nobody vault directory rather than a user
    // entry with nowhere for its vault to live.
    await fs.mkdir(dirPath, { recursive: true })
    await updateVault(dirPath, validated.value, 0, { create: true })
    await setAuthRecord(email, authProof)

    users.push({
      email,
      name,
      folderName,
      registeredAt: new Date().toISOString(),
      approval: 'pending',
    })
    await writeUsers(users)

    return NextResponse.json({ ok: true })
  } catch (err) {
    logError('POST', '/api/auth/register', email, err)
    return NextResponse.json({ error: 'Registration failed' }, { status: 500 })
  }
}
