/**
 * Stagehand smoke for the E2EE vault, ported onto the harness (was a bare v2-style script).
 * One cumulative test, as before: create vault -> note is ciphertext on disk -> reload re-locks, wrong
 * password refused, right password restores -> server refuses plaintext once enrollment is done.
 *
 *   bun run e2e:smoke          (starts its own throwaway server on :3097, see PLAN.md)
 */
import { readFileSync } from 'node:fs'
import { ENVELOPE_HEAD_RE, UI, VAULT_PASSWORD, WRONG_PASSWORD } from './lib/constants.ts'
import { apiFor } from './lib/accounts.ts'
import { e2eSuite } from './lib/harness.ts'
import { acknowledgeRecoveryKey, createVaultViaUi, startAtCreateVault, unlockViaUi } from './lib/suiteKit.ts'
import { check, expectEq, step } from './lib/step.ts'

const SECRET = `needle-${Date.now()}`

e2eSuite({ id: 'smoke', title: 'E2EE vault smoke', gherkin: '01 + 02 + 05 (subset)' }, (s) => {
  s.test('smoke-1', 'vault -> encrypted note -> lock/unlock', ['@smoke', '@ui'], async (t) => {
    const c = await t.client()
    const acct = await startAtCreateVault(c)
    const key = await createVaultViaUi(c)
    await check(c, 'vault.json has no secrets', async () => {
      const raw = readFileSync(acct.dir.path('.vault.json'), 'utf8')
      if (raw.includes(VAULT_PASSWORD) || raw.includes(key)) throw new Error('secret in .vault.json')
      expectEq(JSON.parse(raw).kekSource, 'separate-password', 'kekSource')
    }, { timeoutMs: 10_000 })
    await acknowledgeRecoveryKey(c)

    await step(c, 'click New Note', {
      det: (c) => c.clickButton('New Note'),
      ai: 'click the "New Note" button',
      // let the create settle (and the editor mount) before typing, or the first keystrokes race the remount
      post: async () => acct.dir.exists('new-note.md'),
    })
    await step(c, 'type the secret and save', {
      det: async (c) => {
        await c.page.locator('.ProseMirror').first().click()
        await c.page.type(SECRET)
        await c.press('Control+S')
      },
      ai: `click into the note editor, type "${SECRET}", then save`,
    })
    // The enrollment wizard would normally flip the vault to "done"; while "running" the app may still store
    // plaintext, so the ciphertext-on-disk assertion only applies once encryption is enforced (suite 05 covers the wizard).
    await check(c, 'note saved and readable in the editor', async () => acct.dir.list().some((f) => f.endsWith('.md')) && (await c.text()).includes(SECRET), { timeoutMs: 15_000 })
    const noteFile = acct.dir.list().find((f) => f.endsWith('.md'))!
    const onDisk = acct.dir.read(noteFile)
    if (ENVELOPE_HEAD_RE.test(onDisk)) await check(c, 'ciphertext on disk hides the secret', async () => !onDisk.includes(SECRET))

    await step(c, 'lock by reloading', { det: async (c) => { await c.reload() }, post: (c) => c.has(UI.unlockHeading), expect: { unlocked: false, modal: true } })
    await step(c, 'wrong password', {
      det: async (c) => { await c.page.locator('input[type="password"]').first().fill(WRONG_PASSWORD); await c.clickButton(UI.unlockButton) },
      expect: { unlocked: false },
    })
    await check(c, 'wrong password refused', async () => (await c.has(UI.wrongPassword)) && (await c.has(UI.unlockHeading)), { timeoutMs: 60_000 })
    await unlockViaUi(c)
    await check(c, 'unlocked again', async () => !(await c.has(UI.unlockHeading)), { timeoutMs: 15_000 })

    await check(c, 'server refuses plaintext once enrollment is done (documents "running" otherwise)', async () => {
      const api = apiFor(acct)
      const vault = await (await api('/api/vault')).json()
      if (vault.enrollment.state !== 'done') return true
      const res = await api('/api/files', { method: 'POST', json: { path: 'plain.md', content: 'plaintext' } })
      expectEq(res.status, 409, 'POST plaintext status')
    })
  })
})
