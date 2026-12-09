/** Reusable multi-step flows shared by suites. Interaction only (steps); assertions live in suites. */
import { VAULT_PASSWORD, UI } from './constants.ts'
import type { Client } from './client.ts'
import { step } from './step.ts'
import { RECOVERY_KEY_RE } from './constants.ts'
import { makeSeparatePasswordAccount, type Account, type RegisterOptions } from './accounts.ts'

/** Separate-password account, signed in in `c`, sitting on "Create your vault". */
export async function startAtCreateVault(c: Client, opts: RegisterOptions = {}): Promise<Account> {
  const acct = await makeSeparatePasswordAccount(opts)
  await c.installSession(acct)
  await step(c, 'open /editor', {
    det: (c) => c.goto('/editor'),
    post: (c) => c.has(UI.createVaultHeading),
    expect: { unlocked: false, modal: true },
  })
  return acct
}

export async function createVaultViaUi(c: Client, password = VAULT_PASSWORD): Promise<string> {
  await step(c, 'fill Vault Password', {
    det: async (c) => {
      const inputs = c.page.locator('input[type="password"], input[name="new-password"]')
      await inputs.nth(0).fill(password)
    },
    ai: 'type %pw% into the Vault Password field',
    variables: { pw: password },
    expect: { unlocked: false, modal: true },
  })
  await step(c, 'fill Confirm', {
    det: async (c) => { await c.page.locator('input[type="password"], input[name="new-password"]').nth(1).fill(password) },
    ai: 'type %pw% into the Confirm field',
    variables: { pw: password },
    expect: { unlocked: false, modal: true },
  })
  await step(c, 'click Create vault', {
    det: (c) => c.clickButton(UI.createVaultButton),
    ai: 'click the "Create vault" button',
    post: (c) => c.has(UI.recoveryHeading),
    postTimeoutMs: 60_000, // Argon2id in the browser
    expect: { unlocked: false, modal: true },
  })
  return await captureRecoveryKey(c)
}

/** Read the recovery key from the DOM (deterministic; never ask a model to transcribe a secret). */
export async function captureRecoveryKey(c: Client): Promise<string> {
  return await c.waitFor('recovery key text', async () => RECOVERY_KEY_RE.exec(await c.text())?.[0] ?? false, 20_000)
}

export async function acknowledgeRecoveryKey(c: Client): Promise<void> {
  await step(c, 'tick recovery acknowledgement', {
    det: async (c) => { await c.page.locator('input[type="checkbox"]').first().click() },
    ai: `tick the checkbox "${UI.recoveryAck}"`,
    expect: { unlocked: false, modal: true },
  })
  await step(c, 'click Continue', {
    det: (c) => c.clickButton('Continue'),
    ai: 'click the Continue button',
    post: async (c) => !(await c.has(UI.recoveryHeading)),
    expect: { unlocked: false, modal: true },
  })
  c.state.unlocked = true
}

/** Unlock via the password gate (after a reload). */
export async function unlockViaUi(c: Client, password = VAULT_PASSWORD): Promise<void> {
  await step(c, 'enter Vault Password', {
    det: async (c) => { await c.page.locator('input[type="password"]').first().fill(password) },
    ai: 'type %pw% into the Vault Password field',
    variables: { pw: password },
    expect: { unlocked: false },
  })
  await step(c, 'click Unlock', {
    det: (c) => c.clickButton(UI.unlockButton),
    ai: 'click the Unlock button',
    post: async (c) => !(await c.has(UI.unlockHeading)),
    postTimeoutMs: 60_000,
    expect: { unlocked: false },
  })
  c.state.unlocked = true
}

/** Plain (non-encrypted) account: separate-password trick, then "Not now". For @plain-only / general suites (10-12). */
export async function startPlainAccount(c: Client, opts: RegisterOptions = {}): Promise<Account> {
  const acct = await startAtCreateVault(c, opts)
  await step(c, 'skip vault encryption', {
    det: async (c) => { await c.page.getByText(UI.skipEncryption).first().click() },
    ai: `click "${UI.skipEncryption}"`,
    post: async (c) => !(await c.has(UI.createVaultHeading)),
    expect: { unlocked: false, modal: true },
  })
  c.state.unlocked = true // no vault: nothing can re-lock
  await c.waitFor('sidebar', async () => (await c.page.locator('[data-tree-node],button').count()) > 0, 20_000)
  return acct
}
