/**
 * Test-only helper for the security-hardening tests (`feature/security-hardening/`).
 *
 * Builds a throwaway `ORGANIZER_DIR` with two approved users (`alice`,
 * `mallory`), mints a real session cookie for each, and mounts the whole server
 * in-process (`createApp().fetch`), so a test can act as a signed-in user and
 * try to reach beyond that user's vault. A canary file sits at the organizer
 * root, outside both vaults: a test that asserts `canaryIntact()` proves the
 * attack did not read, change or delete it.
 *
 * Import this only from `*.test.ts`. It never touches anything but its own
 * temp directory (AGENTS.md: tests must never point at the live vault).
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Hono } from 'hono'

export const CANARY_TEXT = 'canary: this file must never be read, changed or deleted by a vault user'

export interface HarnessUser {
  email: string
  folderName: string
  /** Absolute path of this user's vault directory. */
  dir: string
  /** `Cookie` header value for a signed-in session. */
  cookie: string
}

export interface SecurityHarness {
  /** The organizer root (contains both vaults, the user list and the canary). */
  root: string
  app: Hono
  alice: HarnessUser
  mallory: HarnessUser
  /** Absolute path of the canary file. */
  canaryPath: string
  /** `true` while the canary still exists with its original content. */
  canaryIntact(): Promise<boolean>
  /** Calls the in-process server. `cookie` defaults to none; `ip` sets `X-Forwarded-For`. */
  call(
    pathname: string,
    init?: RequestInit & { cookie?: string; ip?: string; origin?: string },
  ): Promise<Response>
  /** JSON convenience over `call`. */
  json(
    pathname: string,
    user: HarnessUser | null,
    method: string,
    body?: unknown,
  ): Promise<{ status: number; body: any; res: Response }>
  cleanup(): Promise<void>
}

const ORIGIN = 'http://localhost:3097'

export async function createSecurityHarness(): Promise<SecurityHarness> {
  const saved = {
    ORGANIZER_DIR: process.env.ORGANIZER_DIR,
    NEXTAUTH_URL: process.env.NEXTAUTH_URL,
    NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET,
    APP_URL: process.env.APP_URL,
    TRUST_PROXY: process.env.TRUST_PROXY,
  }
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tinker-security-'))
  process.env.ORGANIZER_DIR = root
  process.env.NEXTAUTH_URL = ORIGIN
  process.env.NEXTAUTH_SECRET = 'security-harness-secret-security-harness-secret'
  delete process.env.APP_URL
  delete process.env.TRUST_PROXY

  const { writeUsers, ensureUserVaultDir } = await import('@/lib/fileSystem')
  const { encodeSessionToken, sessionCookieName } = await import('@/lib/auth')

  const mk = async (name: string): Promise<HarnessUser> => {
    const email = `${name}@example.com`
    const folderName = name
    const dir = path.join(root, folderName)
    return {
      email,
      folderName,
      dir,
      cookie: `${sessionCookieName()}=${await encodeSessionToken({ email, name, sub: email })}`,
    }
  }
  const alice = await mk('alice')
  const mallory = await mk('mallory')

  await writeUsers(
    [alice, mallory].map((u) => ({
      email: u.email,
      folderName: u.folderName,
      registeredAt: new Date().toISOString(),
      approval: 'approved' as const,
    })),
  )
  await ensureUserVaultDir(alice.email)
  await ensureUserVaultDir(mallory.email)

  const canaryPath = path.join(root, '.canary')
  await fs.writeFile(canaryPath, CANARY_TEXT, 'utf-8')

  const { createApp } = await import('@/server/app')
  const app = createApp()

  let counter = 0
  const call: SecurityHarness['call'] = async (pathname, init = {}) => {
    const headers = new Headers(init.headers)
    if (init.cookie) headers.set('cookie', init.cookie)
    // A distinct address per call so the in-memory rate limiter never leaks
    // between tests, unless a test pins one.
    headers.set('x-forwarded-for', init.ip ?? `10.${(++counter >> 8) & 255}.${counter & 255}.7`)
    if (init.origin) headers.set('origin', init.origin)
    const { cookie: _c, ip: _i, origin: _o, ...rest } = init
    return app.fetch(new Request(`${ORIGIN}${pathname}`, { redirect: 'manual', ...rest, headers }))
  }

  const json: SecurityHarness['json'] = async (pathname, user, method, body) => {
    const res = await call(pathname, {
      method,
      cookie: user?.cookie,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await res.text()
    let parsed: unknown = text
    try {
      parsed = text ? JSON.parse(text) : null
    } catch {
      /* not JSON */
    }
    return { status: res.status, body: parsed, res }
  }

  return {
    root,
    app,
    alice,
    mallory,
    canaryPath,
    call,
    json,
    async canaryIntact() {
      try {
        return (await fs.readFile(canaryPath, 'utf-8')) === CANARY_TEXT
      } catch {
        return false
      }
    },
    async cleanup() {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
      await fs.rm(root, { recursive: true, force: true })
    },
  }
}
