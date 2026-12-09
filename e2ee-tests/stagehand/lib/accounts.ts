/**
 * Account recipes from 00-conventions.md section 2. Everything here is HTTP + disk:
 * no model, no browser UI, so seeding is fast, deterministic and cheap.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BASE, REPO_ROOT, VAULT_ROOT } from './config.ts'
import { VAULT_PASSWORD } from './constants.ts'
import { VaultDisk } from './disk.ts'

let counter = 0
/** Fresh X-Forwarded-For so rate-limit buckets don't bleed between scenarios. */
export const uniqueIp = () => `10.${(Date.now() >> 8) & 255}.${(++counter >> 8) & 255}.${counter & 255}`
export const uniqueId = (prefix = 'u') => `${prefix}${Date.now().toString(36)}${(++counter).toString(36)}`

interface KeyringLike {
  createVault(password: string, kekSource: 'login-password' | 'separate-password', opts?: unknown): Promise<{ vault: any; authProof?: string; recoveryKey?: string }>
}

/** Reuse the app's real crypto (same trick as api-tests/session.ts). Dynamic + untyped so this package doesn't typecheck the app. */
async function keyring(): Promise<KeyringLike> {
  const path = join(REPO_ROOT, 'lib/crypto/keyring.ts')
  return (await import(/* @vite-ignore */ path)) as KeyringLike
}

export interface Account {
  email: string
  name: string
  folder: string
  password: string
  authProof: string
  /** Vault Password: equals `password` for login-password accounts; set explicitly after the separate-password trick. */
  vaultPassword: string
  dir: VaultDisk
  cookies: { name: string; value: string }[]
}

export interface RegisterOptions {
  email?: string
  folder?: string
  password?: string
  approve?: boolean
  /** Register with a server-managed vault (needs SERVER_VAULT_KEY on the server; suite 07). Not built here: see PLAN.md. */
  serverManaged?: boolean
}

export function approveUser(email: string, approval: 'approved' | 'pending' = 'approved'): void {
  const file = join(VAULT_ROOT, '.users.json')
  const users = JSON.parse(readFileSync(file, 'utf8')) as { email: string; approval: string }[]
  for (const u of users) if (u.email === email) u.approval = approval
  writeFileSync(file, JSON.stringify(users, null, 2))
}

/** "the password account" / @login-password: encrypted from birth (kekSource login-password, enrollment done). */
export async function registerPasswordAccount(opts: RegisterOptions = {}): Promise<Account> {
  const id = uniqueId()
  const email = opts.email ?? `${id}@example.com`
  const folder = opts.folder ?? id.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20).padEnd(3, 'x')
  const password = opts.password ?? VAULT_PASSWORD
  const { vault, authProof } = await (await keyring()).createVault(password, 'login-password')
  if (!authProof) throw new Error('createVault returned no authProof')
  const res = await fetch(`${BASE}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': uniqueIp() },
    body: JSON.stringify({ email, name: 'E2E', folderName: folder, authProof, vault }),
  })
  if (!res.ok) throw new Error(`register ${res.status}: ${await res.text()}`)
  if (opts.approve !== false) approveUser(email)
  return { email, name: 'E2E', folder, password, authProof, vaultPassword: password, dir: new VaultDisk(join(VAULT_ROOT, folder)), cookies: [] }
}

/** NextAuth credentials sign-in over HTTP; returns the cookies to inject into a browser context. */
export async function signInApi(acct: Account): Promise<{ name: string; value: string }[]> {
  const jar = new Map<string, string>()
  const absorb = (r: Response) => {
    for (const c of r.headers.getSetCookie()) {
      const [pair] = c.split(';')
      const i = pair!.indexOf('=')
      jar.set(pair!.slice(0, i), pair!.slice(i + 1))
    }
  }
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
  const csrf = await fetch(`${BASE}/api/auth/csrf`)
  absorb(csrf)
  const { csrfToken } = (await csrf.json()) as { csrfToken: string }
  const login = await fetch(`${BASE}/api/auth/callback/credentials`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie(), 'X-Forwarded-For': uniqueIp() },
    body: new URLSearchParams({ csrfToken, email: acct.email, authProof: acct.authProof, json: 'true' }),
  })
  absorb(login)
  const cookies = [...jar].filter(([k]) => /next-auth/.test(k)).map(([name, value]) => ({ name, value }))
  if (!cookies.some((c) => c.name.includes('session-token'))) throw new Error(`sign-in failed (${login.status}): ${(await login.text()).slice(0, 200)}`)
  acct.cookies = cookies
  return cookies
}

/** Authenticated fetch for deterministic assertions/seeding (cookie from signInApi). */
export function apiFor(acct: Account) {
  return async (path: string, init: RequestInit & { json?: unknown } = {}) => {
    const headers = new Headers(init.headers)
    headers.set('Cookie', acct.cookies.map((c) => `${c.name}=${c.value}`).join('; '))
    headers.set('X-Forwarded-For', uniqueIp())
    let body = init.body
    if (init.json !== undefined) {
      headers.set('Content-Type', 'application/json')
      body = JSON.stringify(init.json)
    }
    return fetch(BASE + path, { ...init, headers, body })
  }
}

/**
 * "separate-password test account" (Google stand-in): register + approve + sign in, then delete
 * <vault>/.vault.json while the session lives. The next /editor load shows "Create your vault".
 * Never sign this account out: the password login stops working once the vault is replaced.
 */
export async function makeSeparatePasswordAccount(opts: RegisterOptions = {}): Promise<Account> {
  const acct = await registerPasswordAccount(opts)
  await signInApi(acct)
  rmSync(acct.dir.path('.vault.json'), { force: true })
  acct.vaultPassword = opts.password ?? VAULT_PASSWORD
  return acct
}

/** Seed plaintext notes straight onto disk ("written on disk"), only valid before a vault exists/enrolls. */
export function seedPlainNotes(acct: Account, notes: Record<string, string>): void {
  for (const [rel, body] of Object.entries(notes)) {
    const full = acct.dir.path(rel)
    // dirs: create lazily
    const dir = full.slice(0, Math.max(full.lastIndexOf('/'), full.lastIndexOf('\\')))
    mkdirSync(dir, { recursive: true })
    writeFileSync(full, body)
  }
}
