// The Todo plugin in the desktop app: in Local mode (a folder on this computer, no server) and, when
// E2E_SERVER/E2E_ORGANIZER name a throwaway server, connected. Checks the Todos ribbon button and its
// due-soon badge, quick add, steps on the resting card (done ones last, the last tick completes the
// todo), and that Share is offered only where a server can make links.
//
//   bun run desktop:build && node desktop/e2e/todo.mjs
//   E2E_SERVER=http://localhost:3097 E2E_ORGANIZER=/tmp/todo-vault node desktop/e2e/todo.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { launch, check, finish, toSetup } from './launch.mjs'

const { E2E_SERVER, E2E_ORGANIZER } = process.env
const PASSWORD = 'correct horse battery staple'

/** The board's checks, the same in both modes. `mode` names them; `share` says whether Share is expected. */
async function boardChecks(page, mode, share) {
  const ribbon = page.locator('[data-ribbon-item="todo.board"]')
  await ribbon.waitFor({ timeout: 30000 })
  check(`${mode}: the Todos button is on the ribbon`, true)
  await ribbon.click()
  const input = page.getByTestId('todo-quick-add')
  await input.waitFor({ timeout: 20000 })
  check(`${mode}: it opens the Todo board`, await page.getByTestId('todo-board').isVisible())

  await input.fill('Desk overdue yesterday #desk')
  await input.press('Enter')
  const card = page.locator('[data-testid="todo-card"]', { hasText: 'Desk overdue' })
  await card.waitFor({ timeout: 15000 })
  check(`${mode}: quick add makes a card`, true)
  const badge = ribbon.getByTestId('ribbon-badge')
  await page.waitForFunction(() => document.querySelector('[data-ribbon-item="todo.board"] [data-testid="ribbon-badge"]'), null, { timeout: 15000 }).catch(() => {})
  check(`${mode}: a late todo puts a red badge on the Todos button`, (await badge.count()) === 1 && (await badge.getAttribute('data-tone')) === 'danger', `${await badge.count()}`)

  // Two steps from the open card, then the checklist on the resting card.
  await card.click()
  const open = page.locator('[data-testid="todo-card"][data-expanded="true"]')
  await open.waitFor({ timeout: 5000 })
  for (const step of ['First', 'Second']) {
    await open.getByTestId('todo-step-add').fill(step)
    await open.getByTestId('todo-step-add').press('Enter')
  }
  check(`${mode}: Share is ${share ? 'offered' : 'not offered (no server to make links)'}`, (await open.getByTestId('todo-opt-share').count()) === (share ? 1 : 0))
  await page.keyboard.press('Escape')
  await open.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
  await page.waitForTimeout(800)
  check(`${mode}: the resting card lists its steps`, (await card.getByTestId('todo-face-step').count()) === 2)
  await card.getByTestId('todo-face-step-check').first().check()
  await page.waitForTimeout(800)
  const order = await card.getByTestId('todo-face-step').evaluateAll((els) => els.map((e) => `${e.textContent.trim()}${e.dataset.done ? ':done' : ''}`))
  check(`${mode}: a ticked step moves below the open one`, JSON.stringify(order) === JSON.stringify(['Second', 'First:done']), JSON.stringify(order))
  await card.getByTestId('todo-face-step-check').first().click()
  await page.getByTestId('todo-undo-toast').waitFor({ timeout: 5000 }).catch(() => {})
  await page.waitForTimeout(800)
  check(`${mode}: ticking the last open step completes the todo`, (await card.count()) === 0)
  check(`${mode}: …and takes it off the badge`, (await badge.count()) === 0)
}

// ── Local mode ─────────────────────────────────────────────────────────────
{
  const notesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-desktop-todo-'))
  const { page, close } = await launch({ TINKER_DEFAULT_NOTES_DIR: notesDir })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  try {
    await page.waitForSelector('[data-ribbon-item]', { timeout: 30000 })
    await boardChecks(page, 'Local', false)
    const files = fs.existsSync(path.join(notesDir, 'Todos')) ? fs.readdirSync(path.join(notesDir, 'Todos')).filter((f) => f.endsWith('.md')) : [] // Local mode keeps a .bak beside each write
    const content = files.length === 1 ? fs.readFileSync(path.join(notesDir, 'Todos', files[0]), 'utf8') : ''
    check('Local: the todo is a note in the folder\'s Todos/, named t-<id>.md, done, both steps ticked', /^t-[0-9a-z]{6}\.md$/.test(files[0] ?? '') && content.includes('status: done') && content.includes('- [x] First') && content.includes('- [x] Second'), JSON.stringify(files))
    check('Local: no page errors', errors.length === 0, errors.join(' | '))
  } finally {
    await close()
    fs.rmSync(notesDir, { recursive: true, force: true })
  }
}

// ── A Local workspace of several folders ───────────────────────────────────
// Every path there starts with one of the folders, so the todos go in the first folder's Todos/.
{
  const notesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-desktop-todo-ws-'))
  const second = path.join(notesDir, 'Second')
  fs.mkdirSync(second)
  fs.writeFileSync(path.join(second, 'plan.md'), '# Plan\n')
  const first = path.join(notesDir, 'First')
  fs.mkdirSync(first)
  const { app, page, close } = await launch({ TINKER_DEFAULT_NOTES_DIR: first })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  try {
    await page.waitForSelector('[data-testid=workspace-name]', { timeout: 30000 })
    await app.evaluate(({ dialog }, dir) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] }) }, second)
    await page.getByTestId('workspace-switcher').click()
    await page.getByTestId('workspace-add-folder').click()
    await page.waitForFunction(() => /\+ 1 more/.test(document.querySelector('[data-testid=workspace-name]')?.textContent ?? ''), null, { timeout: 20000 })
    await page.waitForSelector('[data-ribbon-item="todo.board"]', { timeout: 30000 })
    await page.locator('[data-ribbon-item="todo.board"]').click()
    const input = page.getByTestId('todo-quick-add')
    await input.waitFor({ timeout: 20000 })
    await input.fill('Workspace todo')
    await input.press('Enter')
    await page.locator('[data-testid="todo-card"]', { hasText: 'Workspace todo' }).waitFor({ timeout: 15000 }).catch(() => {})
    await page.waitForTimeout(800)
    const dir = path.join(first, 'Todos')
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.md')) : []
    check('Workspace: quick add works and the todo is in the first folder\'s Todos/', files.length === 1 && /^t-[0-9a-z]{6}\.md$/.test(files[0]), JSON.stringify(files))
    check('Workspace: the board shows no error', (await page.getByTestId('todo-error').count()) === 0)
    const inTree = await page.locator('aside[data-sidebar] [data-path="First/Todos"]').count()
    check('Workspace: First/Todos stays out of the explorer', inTree === 0, `${inTree}`)
    check('Workspace: no page errors', errors.length === 0, errors.join(' | '))
  } finally {
    await close()
    fs.rmSync(notesDir, { recursive: true, force: true })
  }
}

// ── Connected ──────────────────────────────────────────────────────────────
if (E2E_SERVER && E2E_ORGANIZER) {
  const EMAIL = `desk-todo-${Date.now()}@example.test`
  const { page, close } = await launch()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  try {
    await toSetup(page)
    await page.fill('input[name=server-url]', E2E_SERVER)
    await page.getByRole('button', { name: 'Connect' }).click()
    await page.waitForSelector('[data-testid=desktop-signin]', { timeout: 20000 })
    await page.goto('app://tinker/register')
    await page.fill('input[name=username]', EMAIL)
    const t = page.locator('input[type=text]')
    await t.nth(0).fill('Desk Todo')
    await t.nth(1).fill(`desktodo${Date.now() % 100000}`)
    await page.fill('input[name=new-password]', PASSWORD)
    await page.fill('input[name=new-password-confirm]', PASSWORD)
    await page.getByRole('button', { name: 'Create account' }).click()
    await page.waitForTimeout(9000)
    const usersFile = path.join(E2E_ORGANIZER, '.users.json')
    const users = JSON.parse(fs.readFileSync(usersFile, 'utf8'))
    const me = users.find((u) => u.email === EMAIL)
    me.approval = 'approved'
    fs.writeFileSync(usersFile, JSON.stringify(users, null, 2))
    await page.goto('app://tinker/login')
    await page.fill('input[type=email], input[name=username]', EMAIL)
    await page.fill('input[type=password]', PASSWORD)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.waitForURL(/app:\/\/tinker\/editor/, { timeout: 40000 })
    await boardChecks(page, 'Connected', true)
    const todoDir = path.join(E2E_ORGANIZER, me.folderName, 'Todos')
    const files = fs.existsSync(todoDir) ? fs.readdirSync(todoDir).filter((f) => f.endsWith('.md')) : []
    check('Connected: the todo reached the server encrypted, under a random name', files.length === 1 && /^t-[0-9a-z]{6}\.md$/.test(files[0]) && !fs.readFileSync(path.join(todoDir, files[0]), 'utf8').includes('Desk overdue'), JSON.stringify(files))
    check('Connected: no page errors', errors.length === 0, errors.join(' | '))
  } finally {
    await close()
  }
} else {
  console.log('SKIP  connected checks (set E2E_SERVER and E2E_ORGANIZER for a throwaway server)')
}

finish()
