/** Process-wide singletons: the report, the recovery budget, the throwaway server, the AI provider. */
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { ACT_MODEL, AI_ENABLED, BASE, BUDGET, GEMINI_API_KEY, RECOVERY_MODEL_ID, RUN_DIR, RUN_ID, STRICT_RECOVERY, RECOVERY_MODEL } from './config.ts'
import { RecoveryBudget } from './recovery/budget.ts'
import { defaultProvider, type RecoveryProvider } from './recovery/provider.ts'
import { ReportBuilder, renderMarkdown } from './report.ts'
import type { TestServer } from './server.ts'

export const runtime = {
  builder: new ReportBuilder({
    runId: RUN_ID,
    base: BASE,
    strictRecovery: STRICT_RECOVERY,
    ai: { enabled: AI_ENABLED, actModel: ACT_MODEL, recoveryModel: RECOVERY_MODEL },
  }),
  runBudget: new RecoveryBudget(BUDGET),
  server: null as TestServer | null,
  provider: (AI_ENABLED ? defaultProvider(GEMINI_API_KEY, RECOVERY_MODEL_ID) : undefined) as RecoveryProvider | undefined,
  /** Replaced in unit tests / alternative backends. */
  setProvider(p: RecoveryProvider | undefined) {
    this.provider = p
  },
}

export function aiStatusLine(): string {
  if (AI_ENABLED) return `AI on: act=${ACT_MODEL}, recovery=${RECOVERY_MODEL_ID}`
  if (process.env.E2E_AI === '0') return 'AI off (E2E_AI=0): deterministic steps only, no fallback or recovery'
  return 'AI off: GEMINI_API_KEY not set, so act() fallback and AI recovery are skipped; deterministic steps still run'
}

/** Rewrite this process's report files. Called after every suite; the runner merges per-suite files. */
export function writeReport(suite: string): void {
  mkdirSync(RUN_DIR, { recursive: true })
  const report = runtime.builder.build()
  const safe = suite.replace(/[^a-z0-9._-]/gi, '_')
  writeFileSync(join(RUN_DIR, `report.${safe}.json`), JSON.stringify(report, null, 2))
  writeFileSync(join(RUN_DIR, `report.${safe}.md`), `> ${aiStatusLine()}\n\n` + renderMarkdown(report))
}

/** The test currently executing (one at a time; bun runs tests in a file serially). */
export interface CurrentTest {
  id: string
  dir: string
  budget: RecoveryBudget
  stepCount: number
}
export const current: { test: CurrentTest | null } = { test: null }
