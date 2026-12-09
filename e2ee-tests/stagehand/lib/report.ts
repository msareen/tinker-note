/**
 * Run report: pure builder + renderers. The harness feeds it events; it knows
 * nothing about browsers. JSON is the source of truth, markdown is for humans/PR comments.
 */
import type { AttemptLog } from './recovery/types.ts'

export type StepStatus = 'passed' | 'recovered' | 'failed'
export type TestStatus = 'passed' | 'recovered' | 'failed' | 'skipped' | 'quarantined-failed' | 'quarantined-passed'

export interface StepRecord {
  index: number
  name: string
  kind: 'step' | 'assert'
  status: StepStatus
  via?: 'det' | 'ai' | 'recovery'
  durationMs: number
  /** det failed but the AI fallback worked: the selector needs refreshing. */
  selectorDrift?: boolean
  error?: string
  recovery?: { attempts: AttemptLog[]; flagged: boolean; flagReasons: string[]; reason?: string }
  ai?: { calls: number; cacheHits: number; inputTokens: number; outputTokens: number }
  evidenceDir?: string
}

export interface TestRecord {
  id: string
  title: string
  suite: string
  tags: string[]
  gherkin?: string
  status: TestStatus
  durationMs: number
  quarantine?: string
  skipReason?: string
  error?: string
  steps: StepRecord[]
}

export interface RunReport {
  runId: string
  startedAt: string
  finishedAt: string
  base: string
  strictRecovery: boolean
  ai: { enabled: boolean; actModel: string; recoveryModel: string }
  tests: TestRecord[]
  totals: Totals
}

export interface Totals {
  tests: Record<TestStatus, number>
  steps: Record<StepStatus, number>
  selectorDrift: number
  flaggedRecoveries: number
  aiCalls: number
  aiCacheHits: number
  aiInputTokens: number
  aiOutputTokens: number
}

const emptyTotals = (): Totals => ({
  tests: { passed: 0, recovered: 0, failed: 0, skipped: 0, 'quarantined-failed': 0, 'quarantined-passed': 0 },
  steps: { passed: 0, recovered: 0, failed: 0 },
  selectorDrift: 0,
  flaggedRecoveries: 0,
  aiCalls: 0,
  aiCacheHits: 0,
  aiInputTokens: 0,
  aiOutputTokens: 0,
})

export function computeTotals(tests: TestRecord[]): Totals {
  const t = emptyTotals()
  for (const test of tests) {
    t.tests[test.status]++
    for (const s of test.steps) {
      t.steps[s.status]++
      if (s.selectorDrift) t.selectorDrift++
      if (s.recovery?.flagged) t.flaggedRecoveries++
      if (s.ai) {
        t.aiCalls += s.ai.calls
        t.aiCacheHits += s.ai.cacheHits
        t.aiInputTokens += s.ai.inputTokens
        t.aiOutputTokens += s.ai.outputTokens
      }
    }
  }
  return t
}

/** A test is "recovered" if it passed but at least one step needed recovery. */
export function deriveTestStatus(steps: StepRecord[], failed: boolean, quarantine?: string): TestStatus {
  if (quarantine) return failed ? 'quarantined-failed' : 'quarantined-passed'
  if (failed || steps.some((s) => s.status === 'failed')) return 'failed'
  if (steps.some((s) => s.status === 'recovered')) return 'recovered'
  return 'passed'
}

export class ReportBuilder {
  private tests: TestRecord[] = []
  private current: TestRecord | null = null
  private startedAt: string
  constructor(
    private meta: { runId: string; base: string; strictRecovery: boolean; ai: RunReport['ai'] },
    private now: () => Date = () => new Date(),
  ) {
    this.startedAt = now().toISOString()
  }

  startTest(t: Pick<TestRecord, 'id' | 'title' | 'suite' | 'tags' | 'gherkin' | 'quarantine'>): void {
    this.current = { ...t, status: 'passed', durationMs: 0, steps: [] }
  }

  addStep(s: Omit<StepRecord, 'index'>): StepRecord {
    if (!this.current) throw new Error('addStep outside a test')
    const rec: StepRecord = { ...s, index: this.current.steps.length + 1 }
    this.current.steps.push(rec)
    return rec
  }

  endTest(r: { failed: boolean; durationMs: number; error?: string }): TestRecord {
    const cur = this.current
    if (!cur) throw new Error('endTest without startTest')
    cur.durationMs = r.durationMs
    cur.error = r.error
    cur.status = deriveTestStatus(cur.steps, r.failed, cur.quarantine)
    this.tests.push(cur)
    this.current = null
    return cur
  }

  skipTest(t: Pick<TestRecord, 'id' | 'title' | 'suite' | 'tags' | 'gherkin'>, reason: string): void {
    this.tests.push({ ...t, status: 'skipped', durationMs: 0, skipReason: reason, steps: [] })
  }

  build(): RunReport {
    return {
      runId: this.meta.runId,
      startedAt: this.startedAt,
      finishedAt: this.now().toISOString(),
      base: this.meta.base,
      strictRecovery: this.meta.strictRecovery,
      ai: this.meta.ai,
      tests: this.tests,
      totals: computeTotals(this.tests),
    }
  }
}

export function mergeReports(reports: RunReport[]): RunReport {
  if (reports.length === 0) throw new Error('nothing to merge')
  const tests = reports.flatMap((r) => r.tests)
  const first = reports[0]!
  return {
    ...first,
    startedAt: reports.map((r) => r.startedAt).sort()[0]!,
    finishedAt: reports.map((r) => r.finishedAt).sort().at(-1)!,
    tests,
    totals: computeTotals(tests),
  }
}

/** Exit policy. Failed tests always fail; flagged recoveries fail only in strict mode; expired quarantine is the caller's concern. */
export function exitCode(r: RunReport): number {
  if (r.totals.tests.failed > 0) return 1
  if (r.strictRecovery && r.totals.flaggedRecoveries > 0) return 3
  return 0
}

const ICON: Record<string, string> = { passed: 'PASS', recovered: 'RECOVERED', failed: 'FAIL', skipped: 'SKIP', 'quarantined-failed': 'QUARANTINED (failed)', 'quarantined-passed': 'QUARANTINED (passed)' }

export function renderMarkdown(r: RunReport): string {
  const t = r.totals
  const L: string[] = []
  L.push(`# E2E run ${r.runId}`)
  L.push('')
  L.push(`- Target: ${r.base}`)
  L.push(`- AI: ${r.ai.enabled ? `on (act ${r.ai.actModel}, recovery ${r.ai.recoveryModel})` : 'off (deterministic only)'}`)
  L.push(`- Tests: ${t.tests.passed} passed, ${t.tests.recovered} recovered, ${t.tests.failed} failed, ${t.tests.skipped} skipped, ${t.tests['quarantined-failed'] + t.tests['quarantined-passed']} quarantined`)
  L.push(`- Steps: ${t.steps.passed} passed, ${t.steps.recovered} recovered, ${t.steps.failed} failed`)
  L.push(`- Flagged recoveries (possible hidden app bugs): ${t.flaggedRecoveries}${r.strictRecovery ? ' (strict: fails the run)' : ''}`)
  L.push(`- Selector drift (deterministic selector failed, AI fallback worked): ${t.selectorDrift}`)
  L.push(`- AI usage: ${t.aiCalls} calls, ${t.aiCacheHits} cache hits, ${t.aiInputTokens} in / ${t.aiOutputTokens} out tokens`)
  L.push('')
  L.push('| Test | Status | Time | Steps |')
  L.push('|---|---|---|---|')
  for (const x of r.tests) {
    L.push(`| ${x.id} ${x.title} | ${ICON[x.status]} | ${(x.durationMs / 1000).toFixed(1)}s | ${x.steps.length} |`)
  }

  const flagged = r.tests.flatMap((x) => x.steps.filter((s) => s.recovery?.flagged).map((s) => ({ x, s })))
  if (flagged.length) {
    L.push('', '## Flagged recoveries (review: the app may be at fault)', '')
    for (const { x, s } of flagged) {
      L.push(`- **${x.id}** step ${s.index} "${s.name}"`)
      for (const f of s.recovery!.flagReasons) L.push(`  - ${f}`)
      if (s.evidenceDir) L.push(`  - evidence: ${s.evidenceDir}`)
    }
  }

  const recovered = r.tests.flatMap((x) => x.steps.filter((s) => s.status === 'recovered' && !s.recovery?.flagged).map((s) => ({ x, s })))
  if (recovered.length) {
    L.push('', '## Recovered steps', '')
    for (const { x, s } of recovered) {
      const how = s.recovery!.attempts.map((a) => `${a.category} -> ${a.strategy}${a.ok ? '' : ' (failed)'}`).join('; ')
      L.push(`- **${x.id}** step ${s.index} "${s.name}": ${how}`)
    }
  }

  const drift = r.tests.flatMap((x) => x.steps.filter((s) => s.selectorDrift).map((s) => ({ x, s })))
  if (drift.length) {
    L.push('', '## Selector drift (update the deterministic selector)', '')
    for (const { x, s } of drift) L.push(`- **${x.id}** step ${s.index} "${s.name}"`)
  }

  const failed = r.tests.filter((x) => x.status === 'failed' || x.status === 'quarantined-failed')
  if (failed.length) {
    L.push('', '## Failures', '')
    for (const x of failed) {
      L.push(`### ${x.id} ${x.title}${x.quarantine ? ` (quarantined: ${x.quarantine})` : ''}`)
      if (x.error) L.push('', '```', x.error.slice(0, 1500), '```')
      for (const s of x.steps.filter((s) => s.status === 'failed')) {
        L.push(`- step ${s.index} "${s.name}" (${s.kind}): ${s.error?.split('\n')[0] ?? ''}`)
        if (s.recovery) L.push(`  - recovery: ${s.recovery.reason ?? s.recovery.attempts.map((a) => `${a.category}/${a.strategy}`).join(', ')}`)
        if (s.evidenceDir) L.push(`  - evidence: ${s.evidenceDir}`)
      }
      L.push('')
    }
  }
  return L.join('\n') + '\n'
}
