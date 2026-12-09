/**
 * Self-check of the harness itself (selector drift fallback + AI recovery). Tagged @harness: excluded from
 * normal runs; needs GEMINI_API_KEY.   E2E_TAGS=@harness E2E_SKIP_TAGS=@manual bun run e2e --suite 00
 */
import { UI } from '../lib/constants.ts'
import { registerPasswordAccount, signInApi } from '../lib/accounts.ts'
import { e2eSuite } from '../lib/harness.ts'
import { unlockViaUi } from '../lib/suiteKit.ts'
import { check, step } from '../lib/step.ts'

e2eSuite({ id: '00', title: 'Harness self-check', gherkin: '(none)' }, (s) => {
  s.test('00-drift-and-relock', 'wrong selector falls back to act(); unexpected lock screen is recovered and flagged', ['@harness'], async (t) => {
    const c = await t.client()
    const acct = await registerPasswordAccount()
    await signInApi(acct)
    await c.installSession(acct)
    c.account = acct
    await c.goto('/editor')
    await c.waitForText(UI.unlockHeading)
    await unlockViaUi(c)

    await step(c, 'click New Note via a broken selector', {
      det: (c) => c.click('#this-selector-does-not-exist', 1500),
      ai: 'click the "New Note" button in the sidebar',
      post: (c) => c.page.locator('.ProseMirror').count().then((n) => n > 0),
    })
    await check(c, 'new-note.md exists', async () => acct.dir.exists('new-note.md'), { timeoutMs: 15_000 })

    // Reload re-locks the vault, but the test (wrongly) believes it is still unlocked: the harness must notice,
    // re-unlock deterministically, finish the step and FLAG it.
    await c.page.reload({ waitUntil: 'domcontentloaded' })
    c.state.unlocked = true
    await step(c, 'click New Folder while the vault silently re-locked', {
      det: (c) => c.clickButton('New Folder', 2000),
      expect: { unlocked: true },
    })
  })
})
