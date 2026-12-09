/**
 * The recovery loop. Browser-free: every side effect goes through `RecoveryDeps`,
 * so unit tests drive it with fakes.
 *
 * HARD RULES (enforced here, not by convention):
 *  1. An assertion failure is never retried, never classified by an LLM.      (isAssertionFailure)
 *  2. `app-bug` evidence ends recovery immediately; the step fails as an app bug.
 *  3. Only whitelisted strategies run (`allowedStrategies`); an LLM verdict outside the set is discarded.
 *  4. Recovery never runs an assertion and never edits data: it dismisses, unlocks, navigates, waits, re-plans the SAME step.
 *  5. A recovered step whose evidence showed app misbehaviour is `flagged`.
 */
import { allowedStrategies, classify, planStrategy } from './classify.ts'
import type { RecoveryBudget } from './budget.ts'
import {
  NEVER_RECOVER,
  isAssertionFailure,
  type AttemptLog,
  type Classification,
  type Evidence,
  type FailureCategory,
  type RecoveryOutcome,
  type RecoveryStrategy,
  type StepExpectation,
} from './types.ts'

export interface RecoveryDeps {
  /** Capture fresh evidence for the failure that just happened. */
  collectEvidence(err: unknown, attempt: number): Promise<Evidence>
  /** Execute one strategy. Must throw if it could not do what it says. */
  execute(strategy: RecoveryStrategy, ctx: { category: FailureCategory; attempt: number; evidence: Evidence }): Promise<string>
  /** Re-run the original step (deterministic first, then AI) from a clean state. Throws on failure. */
  rerun(): Promise<void>
  /** Optional LLM second opinion when rules say `unknown` or low confidence. Result is validated, never trusted. */
  llmClassify?(evidence: Evidence): Promise<{ category: FailureCategory; strategy: RecoveryStrategy; reasoning?: string; rephrased?: string } | null>
  now?(): number
}

export interface RecoveryInput {
  err: unknown
  expect: StepExpectation
  budget: RecoveryBudget
  deps: RecoveryDeps
}

export async function runRecovery(input: RecoveryInput): Promise<RecoveryOutcome> {
  const { budget, deps, expect } = input
  const now = deps.now ?? Date.now
  const attempts: AttemptLog[] = []
  const flagReasons: string[] = []
  let err = input.err

  if (isAssertionFailure(err)) {
    return { outcome: 'skipped', attempts, flagged: false, flagReasons, reason: 'assertion failures are never recovered' }
  }

  let previousCategory: FailureCategory | null = null
  for (let n = 1; ; n++) {
    const gate = budget.check(attempts.length)
    if (!gate.ok) return { outcome: 'failed', attempts, flagged: false, flagReasons, reason: gate.reason }

    const evidence = await deps.collectEvidence(err, n)
    let cls: Classification = classify(evidence, expect)

    if ((cls.category === 'unknown' || cls.confidence === 'low') && deps.llmClassify && !NEVER_RECOVER.has(cls.category)) {
      try {
        const v = await deps.llmClassify(evidence)
        // Rule 3: validate. The model may re-label, but not into a never-recover bucket's opposite
        // (it cannot downgrade app-bug/assertion because we skipped it above) and only to allowed strategies.
        if (v && !NEVER_RECOVER.has(v.category) && allowedStrategies(v.category).includes(v.strategy)) {
          cls = { category: v.category, confidence: 'medium', reasons: [...cls.reasons, `llm: ${v.reasoning ?? v.category}`], suspectedAppBug: cls.suspectedAppBug, source: 'llm' }
        } else if (v && NEVER_RECOVER.has(v.category)) {
          // The model thinks it is an app bug: believe that direction (conservative).
          cls = { category: v.category, confidence: 'medium', reasons: [...cls.reasons, `llm: ${v.reasoning ?? v.category}`], suspectedAppBug: true, source: 'llm' }
        }
      } catch {
        /* classifier failure just means we stay with the rule verdict */
      }
    }

    if (cls.suspectedAppBug) flagReasons.push(...cls.reasons.map((r) => `[${cls.category}] ${r}`))

    if (NEVER_RECOVER.has(cls.category)) {
      attempts.push({ attempt: n, category: cls.category, strategy: 'abort', source: cls.source, note: cls.reasons.join('; '), ok: false, durationMs: 0 })
      return { outcome: 'failed', attempts, flagged: false, flagReasons, reason: `${cls.category}: not recoverable` }
    }

    // Same category twice in a row means the first strategy did not help: escalate along the plan.
    const planIndex = previousCategory === cls.category ? n : 1
    let strategy = planStrategy(cls.category, planIndex)
    if (strategy === 'abort') {
      attempts.push({ attempt: n, category: cls.category, strategy, source: cls.source, note: cls.reasons.join('; '), ok: false, durationMs: 0 })
      return { outcome: 'failed', attempts, flagged: false, flagReasons, reason: `${cls.category}: no safe strategy` }
    }

    budget.consume()
    const t0 = now()
    const log: AttemptLog = { attempt: n, category: cls.category, strategy, source: cls.source, note: cls.reasons.join('; '), ok: false, durationMs: 0 }
    attempts.push(log)
    previousCategory = cls.category
    try {
      const note = await deps.execute(strategy, { category: cls.category, attempt: n, evidence })
      if (note) log.note += ` | ${note}`
      await deps.rerun()
      log.ok = true
      log.durationMs = now() - t0
      return finish(attempts, flagReasons)
    } catch (e) {
      log.durationMs = now() - t0
      log.error = e instanceof Error ? e.message : String(e)
      err = e
      if (isAssertionFailure(e)) {
        // rerun() must not contain assertions, but if it does, stop dead.
        return { outcome: 'failed', attempts, flagged: false, flagReasons, reason: 'assertion raised during recovery rerun' }
      }
    }
  }
}

function finish(attempts: AttemptLog[], flagReasons: string[]): RecoveryOutcome {
  // Rule 5. A vault re-lock or lost session without a reload is itself suspicious, even when unlock fixes it.
  const suspiciousCategories: FailureCategory[] = ['vault-relock', 'session-expired']
  for (const a of attempts) {
    if (suspiciousCategories.includes(a.category)) flagReasons.push(`[${a.category}] recovered via ${a.strategy}; the app should not have lost state here`)
  }
  if (attempts.length >= 2 && new Set(attempts.map((a) => a.category)).size === 1) {
    flagReasons.push(`[${attempts[0]!.category}] needed ${attempts.length} attempts for one category`)
  }
  const unique = [...new Set(flagReasons)]
  return { outcome: 'recovered', attempts, flagged: unique.length > 0, flagReasons: unique }
}
