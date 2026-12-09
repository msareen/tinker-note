/**
 * Suite 01 (gherkins/01-vault-creation-and-unlock.feature). TEMPLATE for the next wave:
 *  - seed accounts over HTTP/disk (accounts.ts), never through the model;
 *  - interaction = step() (det first, ai fallback, recovery); verification = check() (fetch/fs/DOM);
 *  - one account per test for isolation on the shared server.
 */
import { UI, VAULT_PASSWORD, WRONG_PASSWORD, RECOVERY_KEY_RE } from '../lib/constants.ts'
import { registerPasswordAccount, apiFor, signInApi, seedPlainNotes } from '../lib/accounts.ts'
import { e2eSuite } from '../lib/harness.ts'
import { acknowledgeRecoveryKey, createVaultViaUi, startAtCreateVault, unlockViaUi } from '../lib/suiteKit.ts'
import { check, expectEq, step } from '../lib/step.ts'

e2eSuite({ id: '01', title: 'Vault creation, unlock and lock', gherkin: '01-vault-creation-and-unlock.feature' }, (s) => {
  s.test('01-create', 'Create a vault and receive a recovery key', ['@smoke', '@ui'], async (t) => {
    const c = await t.client()
    const acct = await startAtCreateVault(c)
    seedPlainNotes(acct, { 'one.md': 'plain one', 'two.md': 'plain two', 'three.md': 'plain three' })
    const key = await createVaultViaUi(c)

    await check(c, 'recovery key shape', async () => RECOVERY_KEY_RE.test(key))
    await check(c, 'GET /api/vault: separate-password, gen 1, rev 1, enrollment running', async () => {
      const v = await (await apiFor(acct)('/api/vault')).json()
      expectEq(v.kekSource, 'separate-password', 'kekSource')
      expectEq(v.gen, 1, 'gen')
      expectEq(v.rev, 1, 'rev')
      expectEq(v.enrollment.state, 'running', 'enrollment.state')
    }, { timeoutMs: 10_000 })
    await check(c, '.vault.json holds neither the password nor the recovery key', async () => {
      const raw = acct.dir.read('.vault.json')
      if (raw.includes(VAULT_PASSWORD)) throw new Error('password leaked into .vault.json')
      if (raw.includes(key) || raw.includes(key.replace(/-/g, ''))) throw new Error('recovery key leaked into .vault.json')
      const v = JSON.parse(raw)
      expectEq(v.kdf.alg, 'argon2id', 'kdf.alg')
      expectEq(v.kdf.m, 65536, 'kdf.m')
    })
    // The 3 plaintext notes stay plaintext until "Encrypt existing notes" (suite 05).
    await check(c, 'plaintext notes untouched', async () => expectEq(acct.dir.read('one.md'), 'plain one', 'one.md'))
  })

  s.test('01-ack', 'Recovery key must be acknowledged before continuing', ['@ui'], async (t) => {
    const c = await t.client()
    await startAtCreateVault(c)
    await createVaultViaUi(c)
    await check(c, 'Continue is disabled before ticking', async () => (await c.isDisabled('Continue')) === true)
    await acknowledgeRecoveryKey(c)
    await check(c, 'editor shown without asking for the password again', async () => !(await c.has(UI.unlockHeading)) && !(await c.has(UI.recoveryHeading)))
  })

  s.test('01-mismatch', 'Mismatched confirmation and short password are rejected', ['@ui'], async (t) => {
    const c = await t.client()
    const acct = await startAtCreateVault(c)
    await step(c, 'type mismatching passwords', {
      det: async (c) => {
        const f = c.page.locator('input[type="password"], input[name="new-password"]')
        await f.nth(0).fill(VAULT_PASSWORD)
        await f.nth(1).fill('something else12')
      },
      ai: 'type the Vault Password in the first field and "something else12" in the Confirm field',
      expect: { unlocked: false, modal: true },
    })
    await check(c, 'mismatch message + disabled button', async () => (await c.has(UI.mismatch)) && (await c.isDisabled(UI.createVaultButton)) === true, { timeoutMs: 5000 })
    await step(c, 'type 11-character password in both fields', {
      det: async (c) => {
        const f = c.page.locator('input[type="password"], input[name="new-password"]')
        await f.nth(0).fill('short-pass1')
        await f.nth(1).fill('short-pass1')
      },
      expect: { unlocked: false, modal: true },
    })
    await check(c, 'too-short message', async () => (await c.has(UI.tooShort)) && (await c.isDisabled(UI.createVaultButton)) === true, { timeoutMs: 5000 })
    await check(c, 'no vault was created', async () => {
      const r = await apiFor(acct)('/api/vault')
      expectEq(r.status, 404, 'GET /api/vault status')
    })
  })

  s.test('01-unlock', 'Unlock with the correct password', ['@smoke', '@ui', '@login-password'], async (t) => {
    const c = await t.client()
    const acct = await registerPasswordAccount()
    await signInApi(acct)
    await c.installSession(acct)
    c.account = acct
    await step(c, 'open /editor in a fresh browser profile', {
      det: (c) => c.goto('/editor'),
      post: (c) => c.has(UI.unlockHeading),
      expect: { unlocked: false, modal: true },
    })
    await unlockViaUi(c)
    await check(c, 'file tree area is shown', async () => !(await c.has(UI.unlockHeading)), { timeoutMs: 10_000 })
  })

  s.test('01-wrong', 'Wrong password does not unlock', ['@smoke', '@ui', '@login-password'], async (t) => {
    const c = await t.client()
    const acct = await registerPasswordAccount()
    await signInApi(acct)
    await c.installSession(acct)
    await step(c, 'open /editor', { det: (c) => c.goto('/editor'), post: (c) => c.has(UI.unlockHeading), expect: { unlocked: false, modal: true } })
    await step(c, 'submit a wrong password', {
      det: async (c) => {
        await c.page.locator('input[type="password"]').first().fill(WRONG_PASSWORD)
        await c.clickButton(UI.unlockButton)
      },
      ai: 'type %pw% into the Vault Password field and click Unlock',
      variables: { pw: WRONG_PASSWORD },
      expect: { unlocked: false },
    })
    await check(c, 'shows "Incorrect password" and stays on the gate', async () => (await c.has(UI.wrongPassword)) && (await c.has(UI.unlockHeading)), { timeoutMs: 60_000 })
  })
})
