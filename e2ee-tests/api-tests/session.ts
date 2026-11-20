/**
 * Creates a throwaway account on the test server, approves it, signs in through
 * NextAuth's credentials provider, and writes a curl cookie jar that lib.sh
 * passes to every request. AUTH_DISABLED no longer exists, so every API test
 * needs a real session.
 *
 * Run from the repo root (relative imports share the app's crypto code):
 *   ORGANIZER_DIR=/tmp/e2ee-test-vault BASE=http://localhost:3097 \
 *     bun run e2ee-tests/api-tests/session.ts <cookie-jar-path>
 *
 * The server must have been started with the SAME ORGANIZER_DIR, NEXTAUTH_URL
 * (= BASE) and a NEXTAUTH_SECRET. Approval is flipped by editing .users.json
 * directly, which is what an admin does for a first user.
 */
import fs from 'node:fs'
import path from 'node:path'
import * as keyring from '../../lib/crypto/keyring'

const BASE = process.env.BASE ?? 'http://localhost:3097'
const DIR = process.env.ORGANIZER_DIR
const jarPath = process.argv[2]
if (!DIR || !jarPath) {
  console.error('usage: ORGANIZER_DIR=... bun run session.ts <cookie-jar-path>')
  process.exit(2)
}

const email = process.env.TEST_EMAIL ?? 'e2ee-test@example.com'
const password = process.env.TEST_PASSWORD ?? 'correct horse battery staple'

const { vault, authProof } = await keyring.createVault(password, 'login-password')
if (!authProof) throw new Error('no authProof')

const reg = await fetch(`${BASE}/api/auth/register`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email, name: 'E2EE Test', folderName: process.env.TEST_FOLDER ?? 'e2ee-test', authProof, vault }),
})
if (!reg.ok && reg.status !== 409) throw new Error(`register ${reg.status}: ${await reg.text()}`)

const usersFile = path.join(DIR, '.users.json')
const users = JSON.parse(fs.readFileSync(usersFile, 'utf8'))
for (const u of users) if (u.email === email) u.approval = 'approved'
fs.writeFileSync(usersFile, JSON.stringify(users, null, 2))

// NextAuth credentials sign-in: csrf token + its cookie, then the callback.
const jar = new Map<string, string>()
const absorb = (res: Response) => {
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(';')
    const i = pair.indexOf('=')
    jar.set(pair.slice(0, i), pair.slice(i + 1))
  }
}
const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ')

const csrfRes = await fetch(`${BASE}/api/auth/csrf`)
absorb(csrfRes)
const { csrfToken } = (await csrfRes.json()) as { csrfToken: string }

const login = await fetch(`${BASE}/api/auth/callback/credentials`, {
  method: 'POST',
  redirect: 'manual',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookieHeader() },
  body: new URLSearchParams({ csrfToken, email, authProof, json: 'true' }),
})
absorb(login)
if (![...jar.keys()].some((k) => k.includes('session-token'))) {
  throw new Error(`sign-in failed (${login.status}): ${await login.text()}`)
}

// Netscape cookie-jar format so `curl -b <file>` reads it.
const host = new URL(BASE).hostname
const lines = ['# Netscape HTTP Cookie File']
for (const [k, v] of jar) lines.push(`${host}\tFALSE\t/\tFALSE\t0\t${k}\t${v}`)
fs.writeFileSync(jarPath, lines.join('\n') + '\n')
console.log(`signed in as ${email}; cookie jar written to ${jarPath}`)
