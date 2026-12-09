/**
 * Concrete recovery strategies. Deterministic wherever possible; the model is used only to
 * (a) find a dismiss control when the known selectors miss, and (b) re-plan the SAME step.
 * Nothing here asserts anything or touches vault data.
 */
import { guardAiAction, rephrase } from './classify.ts'
import type { Client } from '../client.ts'
import type { Evidence, RecoveryStrategy, StepExpectation } from './types.ts'

export interface StepContext {
  instruction?: string
  expect: StepExpectation
  /** Re-establish any state a reload would drop (e.g. open the note again). Interaction only. */
  restore?: (c: Client) => Promise<void>
}

const CLOSE_SELECTORS = ['[role="dialog"] [aria-label="Close"]', '[aria-modal="true"] [aria-label="Close"]', '[role="dialog"] button[title="Close"]']
const CLOSE_NAMES = ['Close', 'Cancel', 'Dismiss', 'Got it', 'Done', 'Not now']

export async function unlockWithKnownPassword(c: Client): Promise<void> {
  const pw = c.account?.vaultPassword
  if (!pw) throw new Error('no account bound to the client: cannot re-unlock deterministically')
  await c.waitFor('lock screen', async () => (await c.probe())?.lockScreen, 5000)
  await c.page.locator('input[type="password"]').first().fill(pw)
  await c.clickButton('Unlock')
  await c.waitFor('vault unlocked', async () => !(await c.probe())?.lockScreen, 30_000)
  c.state.unlocked = true
}

export async function execute(c: Client, strategy: RecoveryStrategy, ctx: StepContext, evidence: Evidence, attempt: number): Promise<string> {
  switch (strategy) {
    case 'dismiss-overlay': {
      await c.press('Escape')
      if (!(await c.probe())?.modalText) return 'Escape closed it'
      for (const sel of CLOSE_SELECTORS) {
        if ((await c.page.locator(sel).count()) > 0) { await c.page.locator(sel).first().click(); if (!(await c.probe())?.modalText) return `clicked ${sel}` }
      }
      for (const name of CLOSE_NAMES) {
        const b = c.page.getByRole('button', { name })
        if ((await b.count()) > 0) { await b.first().click(); if (!(await c.probe())?.modalText) return `clicked "${name}"` }
      }
      return await aiDismiss(c, ctx)
    }
    case 'reunlock-vault':
      await unlockWithKnownPassword(c)
      return 're-unlocked with the account Vault Password'
    case 'reauth-session': {
      if (!c.account) throw new Error('no account bound')
      const { signInApi } = await import('../accounts.ts')
      await c.installSession({ ...c.account, cookies: await signInApi(c.account) })
      await c.goto('/editor')
      return 're-signed in via API and reloaded /editor'
    }
    case 'reload-restore':
      await c.reload()
      if ((await c.probe())?.lockScreen) await unlockWithKnownPassword(c)
      await ctx.restore?.(c)
      return 'reloaded and restored state'
    case 'renavigate':
      await c.goto(ctx.expect.path ?? '/editor')
      if ((await c.probe())?.lockScreen) await unlockWithKnownPassword(c)
      return `navigated to ${ctx.expect.path ?? '/editor'}`
    case 'wait-and-retry':
      await c.waitFor('loading and toasts to settle', async () => { const p = await c.probe(); return !!p && !p.loading && !p.toastText }, 20_000, 500).catch(() => undefined)
      return 'waited for loading/toast to settle'
    case 'reobserve-replan': {
      if (!ctx.instruction) return 'no instruction to re-plan (deterministic-only step): waiting then retrying'
      const actions = await c.observe(ctx.instruction)
      const safe = actions.filter((a) => guardAiAction(a.description, ctx.instruction).ok)
      if (!safe.length) throw new Error(`observe found no safe candidate (${actions.length} rejected by guard)`)
      await c.actOn(safe[0]!)
      return `re-observed, acted on: ${safe[0]!.description.slice(0, 80)}`
    }
    case 'rephrase-retry':
      c.rephraseLevel = attempt
      return `next AI attempt will use: ${(c.llmRephrase ?? (ctx.instruction ? rephrase(ctx.instruction, attempt) : '')).slice(0, 100)}`
    case 'abort':
      throw new Error('abort is not executable')
  }
}

async function aiDismiss(c: Client, ctx: StepContext): Promise<string> {
  const actions = await c.observe('the control that closes or dismisses the topmost dialog, modal, popover or toast (Close, Cancel, X, Got it)')
  const safe = actions.filter((a) => guardAiAction(a.description, ctx.instruction ?? '').ok)
  if (!safe.length) throw new Error('no safe dismiss control found')
  await c.actOn(safe[0]!)
  if ((await c.probe())?.modalText) throw new Error('overlay still present after AI dismiss')
  return `AI dismissed: ${safe[0]!.description.slice(0, 80)}`
}
