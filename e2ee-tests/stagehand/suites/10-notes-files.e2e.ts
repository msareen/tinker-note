/**
 * Suite 10 (gherkins/10-general-notes-and-files.feature), @smoke scenarios + native-dialog + two-context templates.
 * Plain account (separate-password trick + "Not now"), so on-disk assertions see plaintext.
 */
import { e2eSuite } from '../lib/harness.ts'
import { startPlainAccount } from '../lib/suiteKit.ts'
import { apiFor, seedPlainNotes } from '../lib/accounts.ts'
import { check, expectEq, step } from '../lib/step.ts'
import type { Client } from '../lib/client.ts'

const treeRow = (path: string) => `[data-tree-node][data-path="${path}"]`

async function newNote(c: Client) {
  await step(c, 'click New Note', {
    det: (c) => c.clickButton('New Note'),
    ai: 'click the "New Note" button in the sidebar',
    post: (c) => c.page.locator('.ProseMirror').count().then((n) => n > 0),
  })
}
async function typeInEditor(c: Client, text: string) {
  await step(c, `type "${text}" into the editor`, {
    det: async (c) => {
      await c.page.locator('.ProseMirror').first().click()
      await c.page.type(text)
    },
    ai: `click into the note editor and type "${text}"`,
  })
}
async function save(c: Client) {
  await step(c, 'save with Ctrl+S', {
    det: async (c) => {
      await c.press('Control+S')
    },
    ai: 'click the Save button',
  })
}

e2eSuite({ id: '10', title: 'Notes, files and folders', gherkin: '10-general-notes-and-files.feature' }, (s) => {
  s.test('10-new', 'New Note creates new-note.md and renames from first line on save', ['@smoke', '@ui', '@plain-only'], async (t) => {
    const c = await t.client()
    const acct = await startPlainAccount(c)
    await newNote(c)
    await check(c, 'new-note.md exists on disk', async () => acct.dir.exists('new-note.md'), { timeoutMs: 10_000 })
    await typeInEditor(c, 'My first note')
    await save(c)
    await check(c, 'renamed to my-first-note.md (new-note.md gone)', async () => acct.dir.exists('my-first-note.md') && !acct.dir.exists('new-note.md'), { timeoutMs: 15_000 })
    await check(c, 'file body has the typed text', async () => acct.dir.read('my-first-note.md').includes('My first note'))
  })

  s.test('10-save', 'Open, edit and save with Ctrl+S survives a reload', ['@smoke', '@ui', '@plain-only'], async (t) => {
    const c = await t.client()
    const acct = await startPlainAccount(c)
    seedPlainNotes(acct, { 'first.md': '---\ndate: 2026-01-01\nsource: web\n---\n\nseed\n' })
    await step(c, 'refresh the tree', { det: (c) => c.click('[title="Refresh file tree"]'), ai: 'click the refresh file tree button' })
    await step(c, 'open first.md', {
      det: async (c) => { await (await c.last(treeRow('first.md'))).click() },
      ai: 'click the note named "first" in the sidebar',
      post: (c) => c.page.locator('.ProseMirror').count().then((n) => n > 0),
    })
    await typeInEditor(c, 'hello world')
    await save(c)
    await check(c, 'disk has hello world', async () => acct.dir.read('first.md').includes('hello world'), { timeoutMs: 15_000 })
    await step(c, 'reload /editor', { det: (c) => c.goto('/editor'), expect: { unlocked: true } })
    await step(c, 'reopen first.md', {
      det: async (c) => { await (await c.last(treeRow('first.md'))).click() },
      ai: 'click the note named "first" in the sidebar',
    })
    await check(c, 'editor shows hello world', async () => (await c.page.locator('.ProseMirror').first().innerText()).includes('hello world'), { timeoutMs: 10_000 })
  })

  s.test('10-rename-dialog', 'Context-menu Rename answers the native prompt("New name:")', ['@ui', '@plain-only'], async (t) => {
    const c = await t.client()
    const acct = await startPlainAccount(c)
    // Seeded over the API (deterministic), the UI only does the rename under test.
    const api = apiFor(acct)
    const created = await api('/api/files', { method: 'POST', json: { path: 'a.md', content: 'x' } })
    expectEq(created.status, 200, 'seed POST /api/files')
    await step(c, 'refresh the tree', { det: (c) => c.click('[title="Refresh file tree"]') })
    await c.waitFor('a.md row', async () => (await c.page.locator(treeRow('a.md')).count()) > 0)
    await c.expectDialog({ type: 'prompt', includes: 'New name', text: 'c' })
    await step(c, 'right-click a.md and choose Rename', {
      det: async (c) => {
        // right click is not exposed by the v4 Page API: dispatch the contextmenu event on the row.
        await c.page.evaluate(`document.querySelectorAll('${treeRow('a.md')}')[document.querySelectorAll('${treeRow('a.md')}').length-1].dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true, clientX: 120, clientY: 160, button: 2}))`)
        await c.clickText('Rename')
      },
      ai: 'right-click the "a" note in the sidebar and choose Rename',
    })
    await check(c, 'c.md exists, a.md gone', async () => acct.dir.exists('c.md') && !acct.dir.exists('a.md'), { timeoutMs: 10_000 })
    await check(c, 'the prompt was asked and answered as scripted (and nothing unexpected popped up)', async () => {
      const d = await c.dialogs()
      return d.length === 1 && d[0]!.type === 'prompt' && d[0]!.expected && d[0]!.answer === 'c'
    })
  })

  s.test('10-two-clients', 'Two browsers see the same vault (@two-clients template)', ['@ui', '@two-clients', '@plain-only'], async (t) => {
    const a = await t.client('A')
    const acct = await startPlainAccount(a)
    const b = await t.client('B') // separate profile = separate IndexedDB/localStorage
    await b.installSession(acct)
    await b.goto('/editor')
    b.state.unlocked = true
    const api = apiFor(acct)
    expectEq((await api('/api/files', { method: 'POST', json: { path: 'shared.md', content: 'from api' } })).status, 200, 'seed')
    for (const [name, client] of [['A', a], ['B', b]] as const) {
      await step(client, `client ${name}: refresh tree`, { det: (c) => c.click('[title="Refresh file tree"]'), ai: 'click the refresh file tree button' })
      await check(client, `client ${name} lists shared.md`, async () => (await client.page.locator(treeRow('shared.md')).count()) > 0, { timeoutMs: 15_000 })
    }
  })
})
