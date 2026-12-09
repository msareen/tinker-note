import { describe, expect, test } from 'bun:test'
import { RecoveryBudget } from '../lib/recovery/budget.ts'
import { runRecovery, type RecoveryDeps } from '../lib/recovery/loop.ts'
import { AssertionFailure, type Evidence, type RecoveryStrategy } from '../lib/recovery/types.ts'
import { cleanProbe, evidence } from './helpers.ts'

const budget = () => new RecoveryBudget({ perStep: 2, perTest: 5, perRun: 25, perRunMs: 60_000 })

function deps(evs: Evidence[], opts: { rerun?: (n: number) => void; exec?: string[] } = {}): RecoveryDeps {
  let i = 0
  let reruns = 0
  return {
    async collectEvidence() {
      return evs[Math.min(i++, evs.length - 1)]!
    },
    async execute(strategy: RecoveryStrategy) {
      opts.exec?.push(strategy)
      return ''
    },
    async rerun() {
      reruns++
      opts.rerun?.(reruns)
    },
  }
}

describe('runRecovery', () => {
  test('refuses assertion failures outright', async () => {
    const exec: string[] = []
    const r = await runRecovery({ err: new AssertionFailure('nope'), expect: {}, budget: budget(), deps: deps([evidence()], { exec }) })
    expect(r.outcome).toBe('skipped')
    expect(exec).toEqual([])
  })

  test('stale overlay: dismiss then rerun succeeds -> recovered, not flagged', async () => {
    const exec: string[] = []
    const ev = evidence({ probe: cleanProbe({ modalText: 'Settings' }) })
    const r = await runRecovery({ err: new Error('click intercepted'), expect: {}, budget: budget(), deps: deps([ev], { exec }) })
    expect(r.outcome).toBe('recovered')
    expect(exec).toEqual(['dismiss-overlay'])
    expect(r.flagged).toBe(false)
  })

  test('app bug evidence ends recovery with no attempt executed', async () => {
    const exec: string[] = []
    const ev = evidence({ network: [{ url: '/api/files', method: 'PUT', status: 500, injected: false }] })
    const r = await runRecovery({ err: new Error('timeout'), expect: {}, budget: budget(), deps: deps([ev], { exec }) })
    expect(r.outcome).toBe('failed')
    expect(r.reason).toContain('app-bug')
    expect(exec).toEqual([])
  })

  test('vault re-lock recovers but is FLAGGED', async () => {
    const ev = evidence({ probe: cleanProbe({ lockScreen: true }) })
    const r = await runRecovery({ err: new Error('not found'), expect: {}, budget: budget(), deps: deps([ev]) })
    expect(r.outcome).toBe('recovered')
    expect(r.flagged).toBe(true)
    expect(r.flagReasons.join(' ')).toContain('vault-relock')
  })

  test('escalates to the next strategy when the first one does not help, then exhausts the step budget', async () => {
    const exec: string[] = []
    const ev = evidence({ probe: cleanProbe({ modalText: 'Stuck' }) })
    const r = await runRecovery({
      err: new Error('intercepted'),
      expect: {},
      budget: budget(),
      deps: deps([ev], { exec, rerun: () => { throw new Error('still failing') } }),
    })
    expect(exec).toEqual(['dismiss-overlay', 'reload-restore'])
    expect(r.outcome).toBe('failed')
    expect(r.reason).toContain('step budget')
  })

  test('a rerun that raises an assertion stops recovery immediately', async () => {
    const ev = evidence({ probe: cleanProbe({ loading: true }) })
    const r = await runRecovery({
      err: new Error('timeout'),
      expect: {},
      budget: budget(),
      deps: deps([ev], { rerun: () => { throw new AssertionFailure('wrong text') } }),
    })
    expect(r.outcome).toBe('failed')
    expect(r.reason).toContain('assertion')
  })

  test('LLM verdict for an unknown failure is validated against the closed strategy set', async () => {
    const exec: string[] = []
    const d = deps([evidence({ error: { name: 'Error', message: 'weird' } })], { exec })
    // Model tries to pick a strategy that is not allowed for its category: discarded, falls back to rules (unknown -> reobserve-replan).
    d.llmClassify = async () => ({ category: 'stale-overlay', strategy: 'rephrase-retry', reasoning: 'x' })
    const r = await runRecovery({ err: new Error('weird'), expect: {}, budget: budget(), deps: d })
    expect(exec[0]).toBe('reobserve-replan')
    expect(r.outcome).toBe('recovered')
  })

  test('LLM may escalate to app-bug but never downgrade one', async () => {
    const exec: string[] = []
    const d = deps([evidence({ error: { name: 'Error', message: 'weird' } })], { exec })
    d.llmClassify = async () => ({ category: 'app-bug', strategy: 'abort', reasoning: 'page shows stack trace' })
    const r = await runRecovery({ err: new Error('weird'), expect: {}, budget: budget(), deps: d })
    expect(r.outcome).toBe('failed')
    expect(exec).toEqual([])

    const exec2: string[] = []
    const d2 = deps([evidence({ pageErrors: ['TypeError'] })], { exec: exec2 })
    d2.llmClassify = async () => ({ category: 'slow-load', strategy: 'wait-and-retry' })
    const r2 = await runRecovery({ err: new Error('x'), expect: {}, budget: budget(), deps: d2 })
    expect(r2.outcome).toBe('failed')
    expect(exec2).toEqual([])
  })
})
