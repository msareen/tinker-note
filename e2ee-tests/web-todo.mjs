// The Todo plugin in a real browser (Playwright, headless Chrome) against a THROWAWAY server, on the
// encrypted vault a password account gets at registration. Checks the board (quick add, equal-size
// cards with countdowns, urgency groups, tag filters, manual drag order that survives a reload,
// complete + undo, a repeating todo moving on, Clear completed), that every todo reaches the disk as
// an envelope with a random name (no title in a file name or in .app-state.json), that Todos/ stays
// out of the explorer unless the setting says otherwise, and the phone layout at 390px (bottom nav,
// full-screen list, + sheet, swipe to complete, Back). Cards are edited in place: a click gives one
// focus, with its options inside it; Open as note shows the todo under its title.
//
//   env ORGANIZER_DIR=/tmp/todo-vault NEXTAUTH_URL=http://localhost:3097 NEXTAUTH_SECRET=test-secret-0123456789abcdef \
//       ADMIN_EMAIL=tester@example.com bun run dev --port 3097 &
//   E2E_SERVER=http://localhost:3097 E2E_ORGANIZER=/tmp/todo-vault node e2ee-tests/web-todo.mjs
//
// Reuses the account the other web-*.mjs scripts create (tester@example.com), or makes it.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'

const require = createRequire(new URL('../desktop/package.json', import.meta.url))
const { chromium, devices } = require('playwright-core')

const BASE = process.env.E2E_SERVER
const ORG = process.env.E2E_ORGANIZER
if (!BASE || !ORG) { console.error('set E2E_SERVER and E2E_ORGANIZER'); process.exit(2) }
const EMAIL = 'tester@example.com'
const PASSWORD = 'correct horse battery staple'
const SHOTS = process.env.E2E_SHOTS

let failed = 0
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? `  [${extra}]` : ''}`)
  if (!ok) failed++
}

const browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }), headless: true })
const context = await browser.newContext({ viewport: { width: 1400, height: 900 } })
let page = await context.newPage()
const problems = []
const watch = (p) => p.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
watch(page)
const shot = async (name, p = page) => SHOTS && p.screenshot({ path: path.join(SHOTS, `${name}.png`) })

async function unlockIfAsked(p = page) {
  const field = p.locator('input[placeholder="Vault Password"]')
  await Promise.race([field.waitFor({ timeout: 30000 }), p.waitForSelector('[data-app-ready], aside[data-sidebar], [data-testid="mobile-nav"]', { timeout: 30000 })]).catch(() => {})
  if (await field.count()) {
    await field.fill(PASSWORD)
    await p.getByRole('button', { name: 'Unlock' }).click()
  }
  await p.waitForSelector('aside', { timeout: 60000 })
  await p.waitForTimeout(1000)
}

const titles = () => page.$$eval('[data-testid="todo-board"] [data-testid="todo-card"]', (els) => els.map((e) => e.getAttribute('aria-label').split(',')[0]))
const cardByTitle = (title) => page.locator('[data-testid="todo-card"]', { hasText: title })

async function quickAdd(text) {
  const input = page.getByTestId('todo-quick-add')
  await input.fill(text)
  await input.press('Enter')
  await page.waitForFunction((t) => [...document.querySelectorAll('[data-testid="todo-card"]')].some((c) => c.textContent.includes(t)), text.split(/ (?:#|!|~|every|tomorrow|yesterday|today|in )/)[0], { timeout: 10000 })
}

try {
  // ── account (reused) ─────────────────────────────────────────────────────
  const usersFile = path.join(ORG, '.users.json')
  const exists = fs.existsSync(usersFile) && JSON.parse(fs.readFileSync(usersFile, 'utf8')).some((u) => u.email === EMAIL)
  if (!exists) {
    await page.goto(`${BASE}/register`)
    await page.fill('input[name=username]', EMAIL)
    const t = page.locator('input[type=text]')
    await t.nth(0).fill('Todo Tester')
    await t.nth(1).fill('todotester')
    await page.fill('input[name=new-password]', PASSWORD)
    await page.fill('input[name=new-password-confirm]', PASSWORD)
    await page.getByRole('button', { name: 'Create account' }).click()
    await page.waitForTimeout(9000)
  }
  const users = JSON.parse(fs.readFileSync(usersFile, 'utf8'))
  const me = users.find((u) => u.email === EMAIL)
  me.approval = 'approved'
  fs.writeFileSync(usersFile, JSON.stringify(users, null, 2))
  const vaultDir = path.join(ORG, me.folderName)
  fs.rmSync(path.join(vaultDir, 'Todos'), { recursive: true, force: true })

  await page.goto(`${BASE}/login`)
  await page.fill('input[type=email], input[name=username]', EMAIL)
  await page.fill('input[type=password]', PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL(/\/editor/, { timeout: 60000 })
  await page.waitForSelector('aside[data-sidebar]', { timeout: 60000 })
  await page.waitForTimeout(1500)
  check('the account has an encrypted vault', fs.existsSync(path.join(vaultDir, '.vault.json')))

  // ── the board ────────────────────────────────────────────────────────────
  const ribbonBtn = page.locator('[data-ribbon-item="todo.board"]')
  check('a Todos button is in the ribbon', (await ribbonBtn.count()) === 1)
  await ribbonBtn.click()
  await page.getByTestId('todo-board').waitFor({ timeout: 10000 })
  check('it opens the board in the editor area, pressed', (await ribbonBtn.getAttribute('aria-pressed')) === 'true')
  // Todos and the explorer are one switch: never both showing, never both pressed.
  const explorerBtn = page.locator('[data-ribbon-item="explorer.files"]')
  const sidebarShown = () => page.locator('aside[data-sidebar]').isVisible()
  check('opening Todos hides the explorer, and only Todos is pressed', !(await sidebarShown()) && (await explorerBtn.getAttribute('aria-pressed')) === 'false')
  await explorerBtn.click()
  await page.waitForTimeout(300)
  check('the Explorer button closes the board and shows the explorer', (await page.getByTestId('todo-board').count()) === 0 && (await sidebarShown()) && (await explorerBtn.getAttribute('aria-pressed')) === 'true' && (await ribbonBtn.getAttribute('aria-pressed')) === 'false')
  await ribbonBtn.click()
  await page.getByTestId('todo-board').waitFor({ timeout: 10000 })
  check('…and Todos switches back, hiding it again', !(await sidebarShown()))
  await page.getByTestId('todo-empty').waitFor({ timeout: 10000 })
  check('an empty board explains quick add', (await page.getByTestId('todo-empty').innerText()).includes('#admin'))

  await page.getByTestId('todo-quick-add').fill('Pay rent tomorrow 5pm #home !1')
  await page.waitForTimeout(200)
  const preview = await page.getByTestId('todo-quick-preview').innerText().catch(() => '')
  check('quick add previews what it understood', preview.includes('Tomorrow') && preview.includes('home') && preview.includes('P1'), preview)
  await page.getByTestId('todo-quick-add').press('Enter')
  await page.waitForSelector('[data-testid="todo-card"]', { timeout: 10000 })
  check('…and Enter adds a card titled without the tokens', (await titles())[0] === 'Pay rent', JSON.stringify(await titles()))

  await quickAdd('Water plants every 3 days ~10m #garden')
  await quickAdd('Read a book #home')
  await quickAdd('Renew passport yesterday #admin !2')
  await quickAdd('Plan holiday in 5 days #home #travel')
  check('five todos on the board', (await titles()).length === 5, JSON.stringify(await titles()))

  const boxes = await page.$$eval('[data-testid="todo-card"]', (els) => els.map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)] }))
  check('every card is the same size', boxes.every(([w, h]) => w === boxes[0][0] && h === boxes[0][1]), JSON.stringify(boxes))
  check('…308px tall on desktop', boxes[0][1] === 308, JSON.stringify(boxes[0]))
  check('a card shows its countdown', (await cardByTitle('Pay rent').getByTestId('todo-due').innerText()).startsWith('Tomorrow'))
  check('the overdue one says so', (await cardByTitle('Renew passport').getByTestId('todo-due').innerText()).includes('Yesterday') && (await cardByTitle('Renew passport').getAttribute('data-urgency')) === 'overdue')
  check('the urgency sort groups them, overdue first', (await page.locator('[data-testid^="todo-group-"]').first().getAttribute('data-testid')) === 'todo-group-overdue')
  check('the summary counts open and overdue', (await page.getByTestId('todo-summary').innerText()).startsWith('5 open · 1 overdue'))
  await shot('todo-01-board')

  // ── on disk ──────────────────────────────────────────────────────────────
  const todoDir = path.join(vaultDir, 'Todos')
  const files = fs.readdirSync(todoDir).filter((f) => f.endsWith('.md'))
  check('each todo is a note in Todos/ with a random name', files.length === 5 && files.every((f) => /^t-[0-9a-z]{6}\.md$/.test(f)), JSON.stringify(files))
  const contents = files.map((f) => fs.readFileSync(path.join(todoDir, f), 'utf8'))
  check('…stored as an envelope, with no title in it', contents.every((c) => c.startsWith('---\ntnk:') && !c.includes('rent') && !c.includes('passport')))
  const appState = fs.readFileSync(path.join(vaultDir, '.app-state.json'), 'utf8')
  const ordering = JSON.parse(appState).ordering?.Todos ?? []
  check('the board order is the folder order in .app-state.json, names only', files.every((f) => ordering.includes(f)) && !/rent|passport|plants|holiday|book/i.test(appState), JSON.stringify(ordering))

  // ── explorer ─────────────────────────────────────────────────────────────
  const treeHasTodos = () => page.locator('aside[data-sidebar] [data-sidebar-view="explorer.files"]').getByText('Todos', { exact: true }).count()
  check('the Todos folder is not in the file explorer', (await treeHasTodos()) === 0)

  // ── tag filters ──────────────────────────────────────────────────────────
  await page.getByTestId('todo-tag-home').click()
  check('a tag filters the board', JSON.stringify((await titles()).sort()) === JSON.stringify(['Pay rent', 'Plan holiday', 'Read a book']), JSON.stringify(await titles()))
  await page.getByTestId('todo-tag-travel').click()
  check('two tags match any by default', (await titles()).length === 3)
  await page.getByTestId('todo-tag-match').click()
  check('…or all of them', JSON.stringify(await titles()) === JSON.stringify(['Plan holiday']), JSON.stringify(await titles()))
  await page.getByRole('button', { name: 'All', exact: true }).click()
  check('All clears the filter', (await titles()).length === 5)

  // ── complete, undo, repeat ───────────────────────────────────────────────
  await cardByTitle('Read a book').getByTestId('todo-toggle').click()
  await page.getByTestId('todo-undo-toast').waitFor({ timeout: 5000 })
  check('completing hides the card and offers undo', !(await titles()).includes('Read a book'))
  await page.getByTestId('todo-undo').click()
  await page.waitForTimeout(800)
  check('undo brings it back', (await titles()).includes('Read a book'))

  // ── due-soon badge on the ribbon ─────────────────────────────────────────
  const badgeSel = '[data-ribbon-item="todo.board"] [data-testid="ribbon-badge"]'
  const badgeNow = () => page.evaluate((sel) => { const b = document.querySelector(sel); return b ? { n: Number(b.textContent), tone: b.getAttribute('data-tone') } : { n: 0, tone: null } }, badgeSel)
  const waitBadge = (n) => page.waitForFunction(([sel, n]) => Number(document.querySelector(sel)?.textContent ?? 0) === n, [badgeSel, n], { timeout: 10000 }).then(() => true, () => false)
  const badgeBefore = await badgeNow()
  check('the Todos icon carries a badge: late or due within a day', badgeBefore.n >= 1 && (await page.locator('[data-ribbon-item="todo.board"]').getAttribute('aria-label')).includes('due within a day'), JSON.stringify(badgeBefore))
  await quickAdd('Badge check yesterday')
  check('a late todo adds one to the badge, which turns red', (await waitBadge(badgeBefore.n + 1)) && (await badgeNow()).tone === 'danger', JSON.stringify(await badgeNow()))
  await cardByTitle('Badge check').getByTestId('todo-toggle').click()
  check('completing it takes it off the badge', await waitBadge(badgeBefore.n), JSON.stringify(await badgeNow()))
  const badgeOnDesktop = (await badgeNow()).n

  const beforeDue = await cardByTitle('Water plants').getByTestId('todo-due').innerText()
  await cardByTitle('Water plants').getByTestId('todo-toggle').click()
  await page.waitForTimeout(800)
  const afterDue = await cardByTitle('Water plants').getByTestId('todo-due').innerText().catch(() => '')
  check('a repeating todo stays open with its next date', (await titles()).includes('Water plants') && afterDue.length > 0 && afterDue !== beforeDue, `${beforeDue} → ${afterDue}`)

  // ── editing in place ─────────────────────────────────────────────────────
  const openCard = page.locator('[data-testid="todo-card"][data-expanded="true"]')
  await cardByTitle('Renew passport').click()
  await openCard.waitFor({ timeout: 5000 })
  check('a click gives the card focus, its options inside it', (await openCard.getByTestId('todo-options').count()) === 1 && (await page.locator('[role="dialog"]').count()) === 0)
  // Nothing overlaps the open card: the cards around it moved out of its way.
  const overlaps = () => page.evaluate(() => {
    const open = document.querySelector('[data-testid="todo-card"][data-expanded="true"]').getBoundingClientRect()
    return [...document.querySelectorAll('[data-testid="todo-card"]:not([data-expanded])')].filter((el) => {
      const r = el.getBoundingClientRect()
      return r.left < open.right - 1 && r.right > open.left + 1 && r.top < open.bottom - 1 && r.bottom > open.top + 1
    }).map((el) => el.getAttribute('aria-label'))
  })
  {
    await page.waitForTimeout(350) // the opening lift and the neighbours sliding
    const size = await openCard.evaluate((card) => {
      const c = card.getBoundingClientRect(), rest = document.querySelector('[data-testid="todo-card"]:not([data-expanded])').getBoundingClientRect()
      return { w: Math.round(c.width / rest.width * 100) / 100, h: Math.round(c.height - rest.height) }
    })
    check('…and opens up two columns wide, at least as tall as a card', size.w > 1.9 && size.h >= 0, JSON.stringify(size))
    const covered = await overlaps()
    check('…pushing the cards around it aside rather than covering them', covered.length === 0, JSON.stringify(covered))
  }
  check('…with the title ready to type in', await page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'todo-title-input'))
  await page.keyboard.press('End')
  await page.keyboard.type(' (EU)')
  await page.keyboard.press('Enter')
  check('Enter in the title moves on to the details', await page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'todo-details'))
  await page.keyboard.type('Photos from the booth.')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('Bring ID.')
  check('Shift+Enter in the details starts a new line', (await openCard.getByTestId('todo-details').inputValue()) === 'Photos from the booth.\nBring ID.')
  await page.keyboard.press('Enter')
  check('Enter in the details goes to the next row ("Add a step")', await page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'todo-step-add'))
  await openCard.getByTestId('todo-step-add').fill('Book appointment')
  await openCard.getByTestId('todo-step-add').press('Enter')
  await openCard.getByTestId('todo-step-add').fill('Pay fee')
  await openCard.getByTestId('todo-step-add').press('Enter')
  await openCard.getByTestId('todo-step-check').first().check()
  await page.waitForTimeout(300)
  const stepOrder = await openCard.getByTestId('todo-step').evaluateAll((els) => els.map((e) => `${e.querySelector('input[data-testid="todo-step-text"]').value}${e.dataset.done ? ':done' : ''}`))
  check('a ticked step moves below the open ones, past a divider, struck through and dimmed', JSON.stringify(stepOrder) === JSON.stringify(['Pay fee', 'Book appointment:done']) && (await openCard.locator('[data-testid="todo-step"][data-done] input[data-testid="todo-step-text"]').evaluate((el) => getComputedStyle(el).textDecorationLine.includes('line-through'))), JSON.stringify(stepOrder))
  await openCard.getByTestId('todo-opt-priority').click()
  await openCard.getByTestId('todo-priority-1').click()
  await openCard.getByTestId('todo-opt-tags').click()
  await openCard.getByTestId('todo-tag-input').fill('urgent')
  await openCard.getByTestId('todo-tag-input').press('Enter')
  await page.waitForTimeout(800)
  const coveredAfter = await openCard.count() ? await overlaps() : []
  check('as it grows with what is typed, it still covers no other card', coveredAfter.length === 0, JSON.stringify(coveredAfter))
  await shot('todo-03-inline')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  check('Escape puts the card down, not the board', (await openCard.count()) === 0 && (await page.getByTestId('todo-board').count()) === 1)
  const face = await cardByTitle('Renew passport (EU)').innerText().catch(() => '')
  check('the edits show on the card', face.includes('#urgent') && face.includes('1/2'), face)
  const restingCard = cardByTitle('Renew passport (EU)')
  const faceSteps = () => restingCard.getByTestId('todo-face-step').evaluateAll((els) => els.map((e) => `${e.textContent.trim()}${e.dataset.done ? ':done' : ''}`))
  check('the details and the checklist show on the card without opening it, done steps last', face.includes('Photos from the booth.') && JSON.stringify(await faceSteps()) === JSON.stringify(['Pay fee', 'Book appointment:done']), JSON.stringify(await faceSteps()))
  await shot('todo-03-face')
  // "Pay fee" is the last open step: ticking it completes the todo.
  await restingCard.getByTestId('todo-face-step-check').first().click()
  // An earlier Undo toast may still be up: wait for this one's text, not just for a toast.
  await page.getByTestId('todo-undo-toast').filter({ hasText: 'All steps done' }).waitFor({ timeout: 5000 }).catch(() => {})
  {
    const toast = await page.getByTestId('todo-undo-toast').innerText().catch(() => '')
    const open = await openCard.count()
    const left = (await titles()).includes('Renew passport (EU)')
    check('ticking the last open step on the resting card completes the todo', open === 0 && !left && toast.includes('All steps done'), JSON.stringify({ open, left, toast }))
  }
  await page.getByTestId('todo-undo').click()
  await page.waitForTimeout(1000)
  check('…undo brings it back with both steps ticked', (await titles()).includes('Renew passport (EU)') && (await restingCard.innerText()).includes('2/2'))
  await restingCard.locator('[data-testid="todo-face-step"]', { hasText: 'Pay fee' }).getByTestId('todo-face-step-check').uncheck()
  await page.waitForTimeout(1000)
  check('unticking a step on the card works too', (await restingCard.innerText()).includes('1/2') && JSON.stringify(await faceSteps()) === JSON.stringify(['Pay fee', 'Book appointment:done']))
  await cardByTitle('Renew passport (EU)').click()
  await openCard.waitFor({ timeout: 5000 })
  check('…and are kept', (await openCard.getByTestId('todo-details').inputValue()) === 'Photos from the booth.\nBring ID.' && (await openCard.getByTestId('todo-step').count()) === 2 && !(await openCard.getByTestId('todo-step-check').first().isChecked()))
  await openCard.getByTestId('todo-details').click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  check('with steps, Enter in the details goes to the first step shown (the first open one)', await page.evaluate(() => document.activeElement?.value === 'Pay fee'))
  await page.getByTestId('todo-summary').click()
  check('a click outside puts it down', (await openCard.count()) === 0)
  check('…and lets go of the focus (nothing on the card keeps it)', await page.evaluate(() => !document.activeElement?.closest('[data-testid="todo-card"]')))

  // In the open card too: ticking the last open step completes the todo and puts the card down.
  await cardByTitle('Plan holiday').click()
  await openCard.waitFor({ timeout: 5000 })
  await openCard.getByTestId('todo-step-add').fill('Book flights')
  await openCard.getByTestId('todo-step-add').press('Enter')
  await page.waitForTimeout(500)
  await openCard.getByTestId('todo-step-check').first().click()
  await page.getByTestId('todo-undo-toast').waitFor({ timeout: 5000 })
  await page.waitForTimeout(500)
  check('ticking the last step in the open card completes the todo and puts the card down', (await openCard.count()) === 0 && !(await titles()).includes('Plan holiday'))
  await page.getByTestId('todo-undo').click()
  await page.waitForTimeout(1000)
  check('…and undo brings it back', (await titles()).includes('Plan holiday'))

  // The options sit at the bottom of the open card, however little text is above them.
  await cardByTitle('Plan holiday').click()
  await openCard.waitFor({ timeout: 5000 })
  const gap = await openCard.evaluate((card) => card.getBoundingClientRect().bottom - card.querySelector('[data-testid="todo-options-dock"]').getBoundingClientRect().bottom)
  check('the options sit at the bottom of the open card', gap >= 0 && gap <= 16, String(gap))
  await openCard.getByTestId('todo-opt-due').click()
  const due = await openCard.getByTestId('todo-panel-due').evaluate((panel) => {
    const box = (sel) => panel.querySelector(sel).getBoundingClientRect()
    const p = panel.getBoundingClientRect(), d = box('[data-testid="todo-date"]'), t = box('[data-testid="todo-time"]')
    return { date: Math.round(d.width), time: Math.round(t.width), inside: d.left >= p.left && d.right <= p.right + 0.5 && t.right <= p.right + 0.5 }
  })
  check('the due panel shows a usable date and time field, inside the card', due.date >= 110 && due.time >= 90 && due.inside, JSON.stringify(due))
  await page.keyboard.press('Escape')

  // ── share link ───────────────────────────────────────────────────────────
  fs.rmSync(path.join(vaultDir, '.shared'), { recursive: true, force: true })
  await cardByTitle('Renew passport (EU)').click()
  await openCard.getByTestId('todo-opt-share').click()
  check('Share warns that the copy is not end-to-end encrypted', (await openCard.getByTestId('todo-panel-share').innerText()).includes('not end-to-end'))
  await openCard.getByTestId('todo-share-create').click()
  await openCard.getByTestId('todo-share-url').waitFor({ timeout: 10000 })
  const shareUrl = await openCard.getByTestId('todo-share-url').inputValue()
  check('Create link gives a /share/ link', /\/share\/[0-9a-f-]{36}$/.test(shareUrl), shareUrl)
  const sharedFiles = fs.existsSync(path.join(vaultDir, '.shared', 'Todos')) ? fs.readdirSync(path.join(vaultDir, '.shared', 'Todos')) : []
  const sharedCopy = sharedFiles.length === 1 ? fs.readFileSync(path.join(vaultDir, '.shared', 'Todos', sharedFiles[0]), 'utf8') : ''
  check('the shared copy is the readable todo page, without its private keys', sharedCopy.includes('title: "Renew passport (EU)"') && sharedCopy.includes('**Priority** high') && sharedCopy.includes('- [x] Book appointment') && !sharedCopy.includes('type: todo'), sharedCopy.slice(0, 300))
  const visitor = await browser.newContext()
  const vpage = await visitor.newPage()
  await vpage.goto(shareUrl)
  const shareText = await vpage.locator('body').innerText()
  check('anyone with the link sees the todo, titled, with its steps', shareText.includes('Renew passport (EU)') && shareText.includes('Book appointment') && shareText.includes('Priority'), shareText.slice(0, 200))
  await openCard.getByTestId('todo-title-input').fill('Renew passport (EU) soon')
  await openCard.getByTestId('todo-title-input').press('Enter')
  await page.waitForTimeout(1500)
  await vpage.reload()
  check('a change on the board reaches the shared page', (await vpage.locator('body').innerText()).includes('Renew passport (EU) soon'))
  await page.keyboard.press('Escape')
  check('a shared card shows a link mark', (await cardByTitle('Renew passport (EU) soon').getByTestId('todo-shared').count()) === 1)
  await cardByTitle('Renew passport (EU) soon').click()
  await openCard.getByTestId('todo-opt-share').click()
  await openCard.getByTestId('todo-share-stop').click()
  await page.waitForTimeout(1000)
  const gone = await vpage.goto(shareUrl)
  check('Stop sharing ends the link (404)', gone.status() === 404, String(gone.status()))
  const goneText = await vpage.locator('body').innerText()
  check('…and the dead link says the note was deleted or is no longer shared', goneText.includes('This note is no longer available') && goneText.includes('stopped sharing it') && !goneText.includes('could not be found'), goneText.slice(0, 200))
  await shot('todo-share-gone', vpage)
  await visitor.close()
  await page.keyboard.press('Escape')
  await openCard.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
  await page.getByTestId('todo-summary').click()

  // Deleting a shared todo ends its link too (the server revokes it with the note).
  await page.getByTestId('todo-quick-add').fill('Shared then deleted')
  await page.getByTestId('todo-quick-add').press('Enter')
  await cardByTitle('Shared then deleted').waitFor({ timeout: 10000 })
  await cardByTitle('Shared then deleted').click()
  await openCard.getByTestId('todo-opt-share').click()
  await openCard.getByTestId('todo-share-create').click()
  await openCard.getByTestId('todo-share-url').waitFor({ timeout: 10000 })
  const doomedUrl = await openCard.getByTestId('todo-share-url').inputValue()
  await openCard.getByTestId('todo-delete').click()
  await openCard.getByTestId('todo-delete-confirm').click()
  await cardByTitle('Shared then deleted').waitFor({ state: 'detached', timeout: 10000 }).catch(() => {})
  await page.waitForTimeout(800)
  const visitor2 = await browser.newContext()
  const after = await (await visitor2.newPage()).goto(doomedUrl)
  check('deleting a shared todo ends its link (the gone page, 404)', after.status() === 404, String(after.status()))
  await visitor2.close()

  // Open as note: the editor shows the todo under its title, not its random file name.
  await cardByTitle('Renew passport (EU) soon').click()
  await openCard.getByTestId('todo-open-note').click()
  await page.getByTestId('note-title').waitFor({ timeout: 10000 })
  await page.waitForTimeout(500)
  check('Open as note opens it in the editor, titled', (await page.getByTestId('todo-board').count()) === 0 && (await page.getByTestId('note-title').innerText()).trim() === 'Renew passport (EU) soon', await page.getByTestId('note-title').innerText())
  check('…with its details and steps in the body', (await page.locator('.ProseMirror').first().innerText()).includes('Book appointment'))
  await page.locator('[data-ribbon-item="todo.board"]').click()
  await page.getByTestId('todo-board').waitFor({ timeout: 10000 })

  // ── manual order, drag, reload ───────────────────────────────────────────
  await page.getByTestId('todo-sort').selectOption('manual')
  await page.waitForTimeout(300)
  const manual = await titles()
  {
    // All the cards in one grid: opening the first moves the second out of its way, sliding.
    const placeOf = (title) => cardByTitle(title).evaluate((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)] })
    const second = await placeOf(manual[1])
    await cardByTitle(manual[0]).click()
    await openCard.waitFor({ timeout: 5000 })
    await page.waitForTimeout(400)
    const moved = await placeOf(manual[1])
    const covered = await overlaps()
    await shot('todo-03-displace')
    check('in one grid, an open card moves its neighbours aside and covers none', JSON.stringify(moved) !== JSON.stringify(second) && covered.length === 0, JSON.stringify({ second, moved, covered }))
    await page.keyboard.press('Escape')
    await openCard.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
    await page.waitForTimeout(400)
    check('…and they slide back when it is put down', JSON.stringify(await placeOf(manual[1])) === JSON.stringify(second))
  }
  const drag = async (from, to) => {
    const a = await cardByTitle(from).boundingBox()
    const b = await cardByTitle(to).boundingBox()
    await page.mouse.move(a.x + a.width / 2, a.y + 20)
    await page.mouse.down()
    await page.mouse.move(a.x + a.width / 2 + 10, a.y + 25, { steps: 3 })
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 15 })
    await page.waitForTimeout(150)
    await page.mouse.up()
    await page.waitForTimeout(1200)
  }
  await drag(manual.at(-1), manual[0])
  const dragged = await titles()
  check('dragging reorders in My order', dragged[0] === manual.at(-1), `${JSON.stringify(manual)} → ${JSON.stringify(dragged)}`)

  await page.reload()
  await unlockIfAsked()
  if (!(await page.getByTestId('todo-board').count())) await page.locator('[data-ribbon-item="todo.board"]').click()
  await page.waitForSelector('[data-testid="todo-card"]', { timeout: 20000 })
  check('the order survives a reload (and an unlock)', JSON.stringify(await titles()) === JSON.stringify(dragged), JSON.stringify(await titles()))

  await page.getByTestId('todo-sort').selectOption('urgency')
  await page.waitForTimeout(300)
  const u = await titles()
  await drag(u.at(-1), u[0])
  check('in another sort a drag changes nothing', JSON.stringify(await titles()) === JSON.stringify(u))

  // ── done section, clear completed ────────────────────────────────────────
  await cardByTitle('Read a book').getByTestId('todo-toggle').click()
  await page.waitForTimeout(800)
  await page.getByTestId('todo-show-done').check()
  await page.getByTestId('todo-done-toggle').click()
  check('done todos sit in a Done section', (await page.getByTestId('todo-done-section').innerText()).includes('Read a book'))
  await page.getByTestId('todo-clear-completed').click()
  await page.waitForTimeout(1500)
  const archived = fs.existsSync(path.join(todoDir, 'Archive')) ? fs.readdirSync(path.join(todoDir, 'Archive')) : []
  check('Clear completed moves them to Todos/Archive', archived.length === 2 /* Read a book, Badge check */ && fs.readdirSync(todoDir).filter((f) => f.endsWith('.md')).length === 4, JSON.stringify(archived))

  // ── the explorer setting ─────────────────────────────────────────────────
  await page.locator('button[title="Settings"]').click()
  const setting = page.getByTestId('todo-setting-show-folder')
  await setting.waitFor({ timeout: 10000 })
  await setting.check()
  await page.waitForTimeout(1200)
  await page.locator('button[title="Settings"]').click()
  await page.waitForTimeout(500)
  if (await page.getByTestId('todo-board').count()) await page.locator('[data-ribbon-item="todo.board"]').click()
  await page.waitForTimeout(500)
  check('with the setting on, Todos/ shows in the explorer', (await treeHasTodos()) === 1)
  check('the setting itself is stored encrypted', fs.readFileSync(path.join(vaultDir, '.plugin-data', 'todo', 'settings.json'), 'utf8').startsWith('---\ntnk:'))
  await page.locator('button[title="Settings"]').click()
  await setting.uncheck()
  await page.waitForTimeout(1200)
  await page.locator('button[title="Settings"]').click()
  await page.waitForTimeout(500)
  check('…and off again hides it', (await treeHasTodos()) === 0)

  // ── phone ────────────────────────────────────────────────────────────────
  const phoneCtx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, storageState: await context.storageState() })
  // As the installed app: the Back guard (hooks/useMobileBackButton.ts) only runs in standalone mode.
  await phoneCtx.addInitScript(() => {
    const real = window.matchMedia.bind(window)
    window.matchMedia = (q) =>
      q.includes('display-mode: standalone')
        ? { matches: true, media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false }
        : real(q)
  })
  page = await phoneCtx.newPage()
  watch(page)
  await page.goto(`${BASE}/editor`)
  await unlockIfAsked()
  await page.getByTestId('mobile-nav').waitFor({ timeout: 20000 })
  check('a bottom nav bar on the phone home screen', (await page.getByTestId('mobile-nav').innerText()).includes('Notes') && (await page.getByTestId('mobile-nav').innerText()).includes('Todos'))
  check('no desktop ribbon on the phone', (await page.getByTestId('activity-ribbon').count()) === 0)
  const barOrder = async () => {
    const nav = await page.getByTestId('mobile-nav').boundingBox()
    const actions = await page.getByTestId('mobile-actions').boundingBox()
    return !!nav && !!actions && nav.y + nav.height <= actions.y + 1 && actions.y + actions.height >= 844 - 40
  }
  check('the Notes/Todos bar sits above the +, camera and mic actions, which are at the bottom', await barOrder())
  const phoneBadge = page.locator('[data-testid="mobile-nav-todo.board"] [data-testid="ribbon-badge"]')
  await phoneBadge.waitFor({ timeout: 10000 }).catch(() => {})
  check('the phone bar\'s Todos entry carries the same badge', (await phoneBadge.count()) === 1 && Number(await phoneBadge.innerText()) >= 1, `${await phoneBadge.innerText().catch(() => 'none')} (desktop showed ${badgeOnDesktop})`)
  await page.getByTestId('mobile-nav-todo.board').click()
  await page.waitForSelector('[data-testid="todo-card"]', { timeout: 20000 })
  check('…the same on the Todos screen, so the bar doesn\'t move', await barOrder())
  const pboxes = await page.$$eval('[data-testid="todo-card"]', (els) => els.map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)] }))
  check('Todos fills the screen as one column', pboxes.every(([w]) => w > 330), JSON.stringify(pboxes))
  check('…cards 252px tall on the phone', pboxes.every(([, h]) => h === 252), JSON.stringify(pboxes))
  check('the nav bar stays, Todos selected', (await page.getByTestId('mobile-nav-todo.board').getAttribute('aria-current')) === 'page')
  await shot('todo-02-phone')

  await page.getByTestId('todo-fab').tap()
  await page.getByTestId('todo-quick-add').fill('Buy milk today #home')
  await page.getByTestId('todo-quick-add').press('Enter')
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="todo-card"]')].some((c) => c.textContent.includes('Buy milk')), null, { timeout: 10000 })
  check('the + button adds from a sheet', (await titles()).includes('Buy milk'))

  // Swipe right on a card completes it.
  const card = cardByTitle('Buy milk')
  const box = await card.boundingBox()
  await page.evaluate(async ({ x, y }) => {
    const el = document.elementFromPoint(x, y)
    const fire = (type, cx) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, pointerType: 'touch', clientX: cx, clientY: y, isPrimary: true }))
    fire('pointerdown', x)
    for (let i = 1; i <= 10; i++) { fire('pointermove', x + i * 12); await new Promise((r) => setTimeout(r, 16)) }
    fire('pointerup', x + 120)
  }, { x: box.x + 40, y: box.y + box.height / 2 })
  await page.waitForTimeout(1000)
  check('swiping right completes a card', !(await titles()).includes('Buy milk'), JSON.stringify(await titles()))

  await cardByTitle('Pay rent').click()
  const phoneCard = page.locator('[data-testid="todo-card"][data-expanded="true"]')
  await phoneCard.waitFor({ timeout: 5000 })
  await page.waitForTimeout(250)
  const pc = await phoneCard.boundingBox()
  const area = await page.getByTestId('todo-canvas').boundingBox()
  const gaps = [pc.x - area.x, area.x + area.width - pc.x - pc.width, pc.y - area.y, area.y + area.height - pc.y - pc.height].map(Math.round)
  check('on the phone the open card fills the card area (not the screen) with a gap round it, options inside', gaps.every((g) => g === 12) && (await phoneCard.getByTestId('todo-options').count()) === 1, JSON.stringify({ gaps, pc, area }))
  check('…so the Todos header and the Notes/Todos bar stay in view', (await page.getByTestId('mobile-nav').isVisible()) && (await page.locator('[data-testid="todo-board"] h1, [data-testid="todo-summary"]').first().isVisible()))
  check('…with a Back button, and the rest dimmed', (await phoneCard.getByTestId('todo-card-back').isVisible()) && (await page.getByTestId('todo-card-backdrop').count()) === 1)
  await shot('todo-05-phone-open')
  await phoneCard.getByTestId('todo-card-back').click()
  await page.waitForTimeout(400)
  check('the Back button puts it down, on the Todos screen', (await phoneCard.count()) === 0 && (await page.getByTestId('todo-board').isVisible()))
  await cardByTitle('Pay rent').click()
  await phoneCard.waitFor({ timeout: 5000 })
  await page.evaluate(() => (document.activeElement)?.blur())
  await page.goBack()
  await page.waitForTimeout(500)
  check('Back puts the card down and stays on Todos', (await phoneCard.count()) === 0 && (await page.getByTestId('todo-board').isVisible()))
  await cardByTitle('Pay rent').click()
  await phoneCard.getByTestId('todo-open-note').click()
  await page.waitForTimeout(1500)
  const phoneBoard = await page.getByTestId('todo-board').isVisible().catch(() => false)
  const phoneTitle = await page.locator('[data-testid="note-title"]:visible').first().innerText({ timeout: 5000 }).catch(() => '(none)')
  await shot('todo-04-phone-note')
  check('Open as note opens it in the editor', !phoneBoard && phoneTitle.trim() === 'Pay rent', `board ${phoneBoard}, title ${phoneTitle}`)
  await page.goBack()
  await page.waitForTimeout(700)
  check('Back from the note returns to Todos', await page.getByTestId('todo-board').isVisible().catch(() => false))

  check('no uncaught page errors', problems.length === 0, problems.join(' | '))
} catch (e) {
  console.error(e)
  if (problems.length) console.error(problems.join('\n'))
  await shot('todo-error').catch(() => {})
  failed++
} finally {
  await browser.close()
}
console.log(failed ? `\n${failed} FAILED` : '\nall passed')
process.exit(failed ? 1 : 0)
