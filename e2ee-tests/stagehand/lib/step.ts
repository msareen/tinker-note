/**
 * step() / check(): the two verbs a suite uses.
 *
 *  step()  = interaction. Deterministic Playwright-style code first, Stagehand act() as fallback,
 *            AI-driven recovery when both fail for a recoverable reason. May be "recovered".
 *  check() = assertion. Deterministic (fetch/fs/DOM) and NEVER recovered: it throws AssertionFailure,
 *            captures evidence, and the test fails. Waiting inside a check (polling the same
 *            condition) is allowed; changing the page to make it pass is not.
 */
import { join } from 'node:path'
import { STEP_TIMEOUT_MS } from './config.ts'
import { Client } from './client.ts'
import { captureEvidence } from './evidence.ts'
import { execute, type StepContext } from './recovery/executors.ts'
import { allowedStrategies } from './recovery/classify.ts'
import { runRecovery } from './recovery/loop.ts'
import { AssertionFailure, isAssertionFailure, type Evidence, type FailureCategory, type RecoveryStrategy, type StepExpectation } from './recovery/types.ts'
import { current, runtime } from './runtime.ts'
import type { StepRecord } from './report.ts'

export interface StepSpec {
  /** Deterministic implementation (selectors / page API). Preferred. */
  det?: (c: Client) => Promise<void>
  /** Natural-language fallback for Stagehand act(). Also what recovery re-plans. */
  ai?: string
  /** `%name%` placeholders for act(): values never reach the model prompt. */
  variables?: Record<string, string>
  /**
   * Did the interaction take effect? Deterministic and cheap (e.g. "heading visible"). Failing it is an
   * interaction failure (recoverable). Business assertions belong in check(), not here.
   */
  post?: (c: Client) => Promise<boolean | void>
  postTimeoutMs?: number
  expect?: StepExpectation
  /** Re-establish state after a reload during recovery. */
  restore?: (c: Client) => Promise<void>
  /** Never recover (e.g. steps that deliberately provoke a failure). */
  noRecovery?: boolean
}

const LLM_CATEGORIES: FailureCategory[] = ['stale-overlay', 'toast-overlay', 'navigation-drift', 'slow-load', 'vault-relock', 'session-expired', 'element-missing', 'app-bug', 'unknown']
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)

function aiRecord(c: Client, before: Client['usage']) {
  return { calls: c.usage.calls - before.calls, cacheHits: c.usage.cacheHits - before.cacheHits, inputTokens: c.usage.inputTokens - before.inputTokens, outputTokens: c.usage.outputTokens - before.outputTokens }
}

export async function step(c: Client, name: string, spec: StepSpec): Promise<void> {
  const test = current.test
  if (!test) throw new Error('step() outside a test')
  const n = ++test.stepCount
  const dir = join(test.dir, `step-${n}-${slug(name)}`)
  const t0 = Date.now()
  const usage0 = { ...c.usage }
  const expect: StepExpectation = { unlocked: c.state.unlocked, ...spec.expect }
  const ctx: StepContext = { instruction: spec.ai, expect, restore: spec.restore }
  const rec: Omit<StepRecord, 'index'> = { name, kind: 'step', status: 'passed', durationMs: 0 }

  /** One full pass: det, then ai on det failure, then postcondition. Used for the first try and for every recovery rerun. */
  const attempt = async (fromRecovery: boolean): Promise<void> => {
    let drift = false
    const aiInstruction = c.llmRephrase ?? (c.rephraseLevel && spec.ai ? (await import('./recovery/classify.ts')).rephrase(spec.ai, c.rephraseLevel) : spec.ai)
    if (spec.det && !(fromRecovery && c.rephraseLevel > 0 && spec.ai)) {
      try {
        await spec.det(c)
        rec.via = rec.via ?? 'det'
      } catch (e) {
        if (isAssertionFailure(e)) throw e
        if (!spec.ai || !c.aiAvailable) throw e
        await c.act(aiInstruction!, { variables: spec.variables, recovery: fromRecovery })
        rec.via = 'ai'
        drift = true
      }
    } else if (spec.ai) {
      await c.act(aiInstruction!, { variables: spec.variables, recovery: fromRecovery })
      rec.via = 'ai'
    } else if (!spec.det) {
      throw new Error(`step "${name}" has neither det nor ai`)
    }
    if (spec.post) {
      await c.waitFor(`postcondition of "${name}"`, async () => (await spec.post!(c)) !== false, spec.postTimeoutMs ?? STEP_TIMEOUT_MS)
    }
    if (drift && !fromRecovery) rec.selectorDrift = true
    c.rephraseLevel = 0
    c.llmRephrase = null
  }

  try {
    await attempt(false)
  } catch (first) {
    const ev1 = await captureEvidence(c, first, name, join(dir, 'first'), 0).catch(() => null)
    rec.evidenceDir = ev1 ? ev1.files[Object.keys(ev1.files)[0]!]?.replace(/\/[^/]*$/, '') : undefined
    const canRecover = !spec.noRecovery && !isAssertionFailure(first)
    if (!canRecover) {
      rec.status = 'failed'
      rec.error = String((first as Error).stack ?? first)
      finish(c, rec, t0, usage0)
      throw first
    }
    const outcome = await runRecovery({
      err: first,
      expect,
      budget: test.budget,
      deps: {
        collectEvidence: (err, k) => captureEvidence(c, err, name, join(dir, `recovery-${k}`), k),
        execute: (strategy: RecoveryStrategy, x: { category: FailureCategory; attempt: number; evidence: Evidence }) => execute(c, strategy, ctx, x.evidence, x.attempt),
        rerun: () => attempt(true),
        llmClassify: runtime.provider
          ? async (evidence) => {
              const v = await runtime.provider!.classify({
                evidence,
                instruction: spec.ai,
                allowedCategories: LLM_CATEGORIES,
                allowedStrategies: [...new Set(LLM_CATEGORIES.flatMap(allowedStrategies))],
              })
              if (v?.rephrased) c.llmRephrase = v.rephrased
              return v
            }
          : undefined,
      },
    })
    rec.recovery = { attempts: outcome.attempts, flagged: outcome.flagged, flagReasons: outcome.flagReasons, reason: outcome.reason }
    if (outcome.outcome === 'recovered') {
      rec.status = 'recovered'
      rec.via = 'recovery'
      finish(c, rec, t0, usage0)
      return
    }
    rec.status = 'failed'
    rec.error = `${outcome.reason ?? 'recovery failed'}\n---\n${String((first as Error).stack ?? first)}`
    finish(c, rec, t0, usage0)
    throw new Error(`step "${name}" failed${outcome.reason ? ` (${outcome.reason})` : ''}: ${(first as Error).message}`)
  }
  finish(c, rec, t0, usage0)
}

function finish(c: Client, rec: Omit<StepRecord, 'index'>, t0: number, usage0: Client['usage']) {
  rec.durationMs = Date.now() - t0
  const ai = aiRecord(c, usage0)
  if (ai.calls) rec.ai = ai
  runtime.builder.addStep(rec)
}

/**
 * Deterministic assertion. `fn` may poll (returning false until true, up to timeoutMs). It must not mutate the app.
 * Return false/throw => AssertionFailure with evidence; never recovered.
 */
export async function check(c: Client, name: string, fn: () => Promise<boolean | void>, opts: { timeoutMs?: number } = {}): Promise<void> {
  const test = current.test
  if (!test) throw new Error('check() outside a test')
  const n = ++test.stepCount
  const t0 = Date.now()
  const rec: Omit<StepRecord, 'index'> = { name, kind: 'assert', status: 'passed', via: 'det', durationMs: 0 }
  const end = Date.now() + (opts.timeoutMs ?? 0)
  let lastErr: unknown = null
  while (true) {
    try {
      const r = await fn()
      if (r !== false) { rec.durationMs = Date.now() - t0; runtime.builder.addStep(rec); return }
      lastErr = new Error('condition was false')
    } catch (e) { lastErr = e }
    if (Date.now() >= end) break
    await new Promise((r) => setTimeout(r, 250))
  }
  const failure = lastErr instanceof AssertionFailure ? lastErr : new AssertionFailure(`${name}: ${(lastErr as Error)?.message ?? lastErr}`)
  const ev = await captureEvidence(c, failure, name, join(test.dir, `step-${n}-assert-${slug(name)}`), 0).catch(() => null)
  rec.status = 'failed'
  rec.error = failure.message
  rec.evidenceDir = ev ? Object.values(ev.files)[0]?.replace(/\/[^/]*$/, '') : undefined
  rec.durationMs = Date.now() - t0
  runtime.builder.addStep(rec)
  throw failure
}

/** Sugar for common equality/inclusion checks so suites read like the gherkins. */
export const expectEq = <T>(actual: T, expected: T, what: string) => {
  if (actual !== expected) throw new AssertionFailure(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}
