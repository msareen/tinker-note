import { NextRequest, NextResponse } from 'next/server'
import { getUserDataDir } from '@/lib/fileSystem'
import { readVault } from '@/lib/vaultStore'
import { checkRateLimit, getClientIp } from '@/lib/rateLimit'
import { checkResetToken, consumeResetToken } from '@/lib/passwordResetTokens'
import { ServerVaultError, unlockForUser } from '@/lib/serverVault'
import { applyLoginPasswordChange } from '@/lib/passwordReset'
import { logAudit } from '@/lib/audit'
import { logApi, logError } from '@/lib/logger'
import { DEFAULT_ARGON2_PARAMS } from '@/lib/crypto/primitives'
import type { ErrorResponse, VaultFile } from '@/types/api'

const finishLocks = new Map<string, Promise<unknown>>()

/** Runs `fn` after any earlier finish for the same email (in-process). */
function withFinishLock<T>(email: string, fn: () => Promise<T>): Promise<T> {
  const key = email.toLowerCase()
  const prev = finishLocks.get(key) ?? Promise.resolve()
  const next = prev.catch(() => {}).then(fn)
  finishLocks.set(key, next)
  void next.catch(() => {}).finally(() => {
    if (finishLocks.get(key) === next) finishLocks.delete(key)
  })
  return next
}

/**
 * Admin password reset for a **server-managed** email/password account — the
 * second half of `bun run reset-password <email>`, which issues a one-time
 * token (`lib/passwordResetTokens.ts`) for the admin to pass on.
 *
 * Two steps, both carrying `{ email, token }`:
 *
 * - `step: 'begin'` checks the token (without using it up) and returns the
 *   Vault Key, unlocked with the server's copy, plus the vault's `rev`.
 * - `step: 'finish'` uses the token up and applies the new password: the
 *   browser has wrapped the key under the new password and derived the new
 *   login proof itself (`keyring.prepareAdminReset`), so the new password never
 *   reaches the server. Same write path as recovery
 *   (`applyLoginPasswordChange`), so vault and login stay in step.
 *
 * Unauthenticated by necessity — the token is the authority. Every failure is
 * the same `401`, so the endpoint doesn't reveal which emails exist.
 */

const FAILED = { error: 'This reset link is invalid or has expired. Ask the server admin for a new one.' }

async function eligible(email: string): Promise<{ baseDir: string; vault: VaultFile } | null> {
  try {
    const baseDir = await getUserDataDir(email)
    const vault = await readVault(baseDir)
    if (!vault || vault.kekSource !== 'login-password' || vault.access !== 'server-managed') return null
    return { baseDir, vault }
  } catch {
    return null
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!checkRateLimit(`reset:ip:${getClientIp(request)}`, { maxAttempts: 20, windowMs: 60_000 })) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 })
  }
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
  const token = typeof body?.token === 'string' ? body.token : ''
  if (!body || !email || !token) return NextResponse.json({ error: 'Malformed request' }, { status: 400 })
  if (!checkRateLimit(`reset:email:${email}`, { maxAttempts: 10, windowMs: 15 * 60_000 })) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 })
  }

  logApi('POST', `/api/auth/reset (${String(body.step)})`, email)
  try {
    const account = await eligible(email)
    if (!account || !(await checkResetToken(email, token))) return NextResponse.json(FAILED, { status: 401 })

    if (body.step === 'begin') {
      const { vk, gen } = unlockForUser(email, account.vault)
      try {
        return NextResponse.json(
          { vk: vk.toString('base64url'), gen, rev: account.vault.rev },
          { headers: { 'Cache-Control': 'no-store' } },
        )
      } finally {
        vk.fill(0)
      }
    }

    if (body.step === 'finish') {
      const { authProofNew, kdf, passwordWrap, expectedRev } = body as {
        authProofNew?: unknown
        kdf?: VaultFile['kdf']
        passwordWrap?: VaultFile['wraps']['password']
        expectedRev?: unknown
      }
      if (
        typeof authProofNew !== 'string' ||
        !authProofNew ||
        typeof expectedRev !== 'number' ||
        !kdf ||
        kdf.alg !== 'argon2id' ||
        typeof kdf.salt !== 'string' ||
        // Pinned, so the salt endpoint's answer for this account keeps looking
        // like everyone else's (and a client can't set a huge memory cost).
        kdf.m !== DEFAULT_ARGON2_PARAMS.m ||
        kdf.t !== DEFAULT_ARGON2_PARAMS.t ||
        kdf.p !== DEFAULT_ARGON2_PARAMS.p ||
        !passwordWrap ||
        passwordWrap.alg !== 'AES-KW' ||
        typeof passwordWrap.ct !== 'string'
      ) {
        return NextResponse.json({ error: 'Malformed request' }, { status: 400 })
      }
      // One finish per account at a time: check the token, apply, and only
      // then use it up — so a refused change (another device changed the vault
      // between begin and finish, or an error) leaves the link working, and two
      // simultaneous finishes can't both pass the check.
      const result = await withFinishLock(email, async () => {
        if (!(await checkResetToken(email, token))) return null
        const applied = await applyLoginPasswordChange(
          email,
          account.baseDir,
          { authProofNew, kdf, passwordWrap, expectedRev },
          '/api/auth/reset',
        )
        if (applied.ok) await consumeResetToken(email, token)
        return applied
      })
      if (!result) return NextResponse.json(FAILED, { status: 401 })
      if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
      await logAudit(account.baseDir, 'password-reset', '.auth.json')
      return NextResponse.json({ ok: true })
    }

    return NextResponse.json({ error: 'step must be "begin" or "finish"' }, { status: 400 })
  } catch (err) {
    if (err instanceof ServerVaultError) return NextResponse.json(FAILED, { status: 401 })
    logError('POST', '/api/auth/reset', email, err)
    return NextResponse.json({ error: 'Reset failed' }, { status: 500 })
  }
}
