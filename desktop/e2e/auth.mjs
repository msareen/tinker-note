// Connected mode, browser sign-in: the main process runs the CLI login protocol, holds the API credential
// encrypted at rest, signs every request itself, survives a restart, and revokes the key on sign-out.
// The system browser is replaced by a file the app writes the link into; the "approval page" step is done
// by calling the same endpoint it calls (POST /api/keys with a client-supplied public key).
// Needs: E2E_SERVER and E2E_ORGANIZER of a throwaway server.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron } from 'playwright-core'
import { desktopDir, check, finish, toSetup } from './launch.mjs'

const { E2E_SERVER, E2E_ORGANIZER } = process.env
if (!E2E_SERVER || !E2E_ORGANIZER) { console.error('set E2E_SERVER and E2E_ORGANIZER'); process.exit(2) }
const EMAIL = `auth-${Date.now()}@example.test`
const PASSWORD = 'correct horse battery staple'
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-desktop-auth-'))
const linkFile = path.join(userData, 'opened-links.txt')
const start = () => electron.launch({ args: [desktopDir], cwd: desktopDir, env: { ...process.env, TINKER_E2E: '1', TINKER_USER_DATA: userData, TINKER_E2E_OPEN_FILE: linkFile } })
const apiKeys = () => JSON.parse(fs.readFileSync(path.join(E2E_ORGANIZER, '.api-keys.json'), 'utf8'))

let app = await start()
let page = await app.firstWindow()
try {
  await toSetup(page)
  await page.fill('input[name=server-url]', E2E_SERVER)
  await page.getByRole('button', { name: 'Connect' }).click()
  await page.waitForSelector('[data-testid=desktop-signin]', { timeout: 20000 })

  // A cookie session to stand in for "the browser where the user is already signed in".
  await page.goto('app://tinker/register')
  await page.fill('input[name=username]', EMAIL)
  const t = page.locator('input[type=text]')
  await t.nth(0).fill('Auth Tester')
  await t.nth(1).fill(`auth${Date.now() % 100000}`)
  await page.fill('input[name=new-password]', PASSWORD)
  await page.fill('input[name=new-password-confirm]', PASSWORD)
  await page.getByRole('button', { name: 'Create account' }).click()
  await page.waitForTimeout(9000)
  const usersFile = path.join(E2E_ORGANIZER, '.users.json')
  const users = JSON.parse(fs.readFileSync(usersFile, 'utf8'))
  users.find((u) => u.email === EMAIL).approval = 'approved'
  fs.writeFileSync(usersFile, JSON.stringify(users, null, 2))
  await page.goto('app://tinker/login')
  await page.fill('input[type=email], input[name=username]', EMAIL)
  await page.fill('input[type=password]', PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL(/app:\/\/tinker\/editor/, { timeout: 40000 })

  // Start the browser login from the preload API (what the SignIn screen's button calls).
  await page.evaluate(() => { window.__login = window.tinkerDesktop.auth.login() })
  let link = ''
  for (let i = 0; i < 40 && !link; i++) { await page.waitForTimeout(250); link = fs.existsSync(linkFile) ? fs.readFileSync(linkFile, 'utf8').trim() : '' }
  check('the login opened the system browser at <server>/cli-auth with keys, state and a loopback port', link.startsWith(`${E2E_SERVER}/cli-auth?`) && /pub=/.test(link) && /xpub=/.test(link) && /state=/.test(link) && /port=\d+/.test(link), link.slice(0, 80))
  check('the link carries no private key or token', !/tnk_|seed|priv/i.test(link))
  const q = new URL(link).searchParams
  const code = await page.evaluate(() => new Promise((res) => { const off = window.tinkerDesktop.auth.onCode((c) => { off(); res(c) }); setTimeout(() => res(null), 1500) }))
  void code // the code event fires before the page subscribes in this flow; its derivation is covered by cli/login.test.ts

  // What the approval page does: register the public key for this account (cookie session).
  const created = await page.evaluate(async (pub) => {
    const r = await fetch('/api/keys', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label: 'Desktop e2e', publicKey: pub }) })
    return { status: r.status, body: await r.json() }
  }, q.get('pub'))
  check('the server registered the public key (no private key returned)', created.status === 200 && !!created.body.id && !created.body.privateKey && !created.body.token, JSON.stringify(created.body).slice(0, 120))
  // …and the page redirects to the loopback listener with nothing secret in it.
  const cb = await fetch(`http://127.0.0.1:${q.get('port')}/callback?${new URLSearchParams({ state: q.get('state'), keyId: created.body.id, email: EMAIL, vault: '0' })}`)
  check('the loopback callback with the right state is accepted', cb.ok)
  const r = await page.evaluate(() => window.__login)
  check('login resolves ok for the right account', r.ok === true && r.email === EMAIL, JSON.stringify(r))

  // Now there is a credential: drop the cookie session and use only it.
  await page.evaluate(() => localStorage.removeItem('desktop-password-signin'))
  const credFile = path.join(userData, 'credentials.bin')
  check('the credential is stored encrypted with the OS keychain (not readable text)', fs.existsSync(credFile) && !fs.readFileSync(credFile, 'latin1').includes('tnk_') && !fs.readFileSync(credFile, 'latin1').includes(EMAIL))
  check('nothing secret in settings.json', !/tnk_|token|cookie/i.test(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8')))

  const viaCredential = await page.evaluate(async () => {
    const s = await (await fetch('/api/auth/session')).json()
    const f = await fetch('/api/files')
    return { email: s.user?.email, files: f.status }
  })
  check('requests are signed in the main process: session answers with the credential and /api/files is 200', viaCredential.email === EMAIL && viaCredential.files === 200, JSON.stringify(viaCredential))
  const log = fs.readFileSync(path.join(userData, 'logs', 'main.log'), 'utf8')
  check('logs contain no token, key or assertion', !/tnk_|eyJ[A-Za-z0-9_-]{10,}/.test(log))

  // Restart: still signed in, straight into the app (no sign-in screen, no password form).
  await app.close()
  app = await start()
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(4000)
  const after = await page.evaluate(async () => ({ signin: !!document.querySelector('[data-testid=desktop-signin]'), email: (await (await fetch('/api/auth/session')).json()).user?.email, url: location.href }))
  check('after a restart the credential is still there (no sign-in screen)', !after.signin && after.email === EMAIL, JSON.stringify(after))

  // Sign out: the key is revoked on the server and forgotten locally.
  const keyId = created.body.id
  const out = await page.evaluate(() => window.tinkerDesktop.auth.logout())
  check('logout reports success', out.ok === true, JSON.stringify(out))
  const rec = apiKeys()[keyId]
  check('the key is revoked on the server (or gone)', !rec || rec.revoked === true || !!rec.revokedAt, JSON.stringify(rec)?.slice(0, 120))
  check('the stored credential is gone', !fs.existsSync(credFile) || (await page.evaluate(() => window.tinkerDesktop.auth.getState())).credential === null)
  const st = await page.evaluate(() => window.tinkerDesktop.auth.getState())
  check('state reports signed out', st.credential === null, JSON.stringify(st))
} finally {
  await app.close().catch(() => {})
  fs.rmSync(userData, { recursive: true, force: true })
}
finish()
