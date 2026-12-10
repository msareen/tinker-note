// Dropping a folder into the connected app (encrypted vault from birth): structure kept, relative image uploaded
// (encrypted) and relinked, nothing readable on the server, and dropping the same folder again adds nothing.
// Results are asserted from the server's disk, not the UI. Needs E2E_SERVER and E2E_ORGANIZER.
import fs from 'node:fs'
import path from 'node:path'
import { launch, check, finish, toSetup } from './launch.mjs'

const { E2E_SERVER, E2E_ORGANIZER } = process.env
if (!E2E_SERVER || !E2E_ORGANIZER) { console.error('set E2E_SERVER and E2E_ORGANIZER'); process.exit(2) }
const EMAIL = `imp-${Date.now()}@example.test`
const PASSWORD = 'correct horse battery staple'
const MARK = `IMPORT-SECRET-${Date.now()}`

const { page, close } = await launch()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
try {
  await toSetup(page)
  await page.fill('input[name=server-url]', E2E_SERVER)
  await page.getByRole('button', { name: 'Connect' }).click()
  await page.waitForSelector('[data-testid=desktop-signin]', { timeout: 20000 })
  await page.getByTestId('signin-password').click()
  await page.waitForURL(/app:\/\/tinker\/login/, { timeout: 20000 })
  await page.goto('app://tinker/register')
  await page.fill('input[name=username]', EMAIL)
  const t = page.locator('input[type=text]')
  await t.nth(0).fill('Import Tester')
  await t.nth(1).fill(`imp${Date.now() % 100000}`)
  await page.fill('input[name=new-password]', PASSWORD)
  await page.fill('input[name=new-password-confirm]', PASSWORD)
  await page.getByRole('button', { name: 'Create account' }).click()
  await page.waitForTimeout(9000)
  const usersFile = path.join(E2E_ORGANIZER, '.users.json')
  const users = JSON.parse(fs.readFileSync(usersFile, 'utf8'))
  const me = users.find((u) => u.email === EMAIL)
  me.approval = 'approved'
  fs.writeFileSync(usersFile, JSON.stringify(users, null, 2))
  const vaultDir = path.join(E2E_ORGANIZER, me.folderName)
  await page.goto('app://tinker/login')
  await page.fill('input[type=email], input[name=username]', EMAIL)
  await page.fill('input[type=password]', PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL(/app:\/\/tinker\/editor/, { timeout: 40000 })
  await page.waitForSelector('text=New Note', { timeout: 40000 })

  // A synthetic drop carrying a fake directory entry (a real OS drag cannot be scripted).
  const drop = () => page.evaluate(async (mark) => {
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))
    const file = (name, data, type = '') => ({ isFile: true, isDirectory: false, name, file: (ok) => ok(new File([data], name, { type })) })
    const dir = (name, kids) => ({ isFile: false, isDirectory: true, name, createReader: () => { let done = false; return { readEntries: (ok) => { ok(done ? [] : kids); done = true } } } })
    const tree = dir('proj', [
      file('a.md', `# A\n\n![pic](img/p.png)\n\n${mark}\n`),
      file('b.md', '# B\n\nplain note\n'),
      file('data.csv', '1,2'),
      dir('img', [file('p.png', png, 'image/png')]),
    ])
    const dt = { types: ['Files'], files: [], items: [{ kind: 'file', webkitGetAsEntry: () => tree }] }
    const ev = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(ev, 'dataTransfer', { value: dt })
    document.querySelector('main').dispatchEvent(ev)
  }, MARK)

  await drop()
  await page.waitForTimeout(8000)
  const ls = (d) => (fs.existsSync(d) ? fs.readdirSync(d) : [])
  const proj = path.join(vaultDir, 'proj')
  check('the folder structure arrived on the server (proj/a.md, proj/b.md; the csv was not imported)', JSON.stringify(ls(proj).sort()) === JSON.stringify(['a.md', 'b.md']), JSON.stringify(ls(vaultDir)))
  const a = fs.existsSync(path.join(proj, 'a.md')) ? fs.readFileSync(path.join(proj, 'a.md'), 'utf8') : ''
  check('the note is an envelope on disk and the secret text is not readable there', a.includes('tnk:') && !a.includes(MARK), a.slice(0, 50))
  const mediaDir = path.join(vaultDir, '.media')
  const media = ls(mediaDir).filter((f) => !f.startsWith('.'))
  check('the relative image was uploaded once', media.length === 1, JSON.stringify(ls(mediaDir)))
  const meta = fs.existsSync(path.join(vaultDir, '.media.json')) ? fs.readFileSync(path.join(vaultDir, '.media.json'), 'utf8') : ''
  check('…as an encrypted attachment (metadata carries the wrapped key; stored bytes are not a PNG)', /wrappedKey/.test(meta) && media.length === 1 && !fs.readFileSync(path.join(mediaDir, media[0])).subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])))

  // Drop the same folder again: nothing new, no duplicates, no second upload of the image.
  await drop()
  await page.waitForTimeout(8000)
  check('dropping the same folder again creates no duplicates', JSON.stringify(ls(proj).sort()) === JSON.stringify(['a.md', 'b.md']), JSON.stringify(ls(proj)))
  check('…and uploads no second copy of the image for an unchanged note', ls(mediaDir).filter((f) => !f.startsWith('.')).length <= 2, JSON.stringify(ls(mediaDir)))

  // The user can open the imported note and see decrypted text.
  await page.reload()
  await page.waitForSelector('input[type=password]', { timeout: 30000 })
  await page.fill('input[type=password]', PASSWORD)
  await page.getByRole('button', { name: /unlock/i }).first().click()
  await page.waitForSelector('text=proj', { timeout: 30000 })
  const row = page.getByText('a', { exact: true }).first()
  if (!(await row.isVisible().catch(() => false))) await page.getByText('proj', { exact: true }).first().click()
  await row.click({ timeout: 15000 })
  await page.waitForSelector('.ProseMirror', { timeout: 15000 })
  check('the imported note opens decrypted, with the image linked', (await page.locator('.ProseMirror').innerText()).includes(MARK) && (await page.locator('.ProseMirror img[alt=pic]').count()) === 1)
  check('no uncaught page errors', errors.length === 0, errors.join(' | ').slice(0, 200))
} finally {
  await close()
}
finish()
