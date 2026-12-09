/**
 * Central configuration. Everything is overridable by env so CI and local runs
 * share one code path. Nothing here may ever point at the live vault; see
 * `assertSafeTarget()` in server.ts.
 */
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export const STAGEHAND_DIR = resolve(import.meta.dir, '..')
export const REPO_ROOT = resolve(STAGEHAND_DIR, '../..')

export const PORT = Number(process.env.E2E_PORT ?? 3097)
export const BASE = process.env.BASE ?? `http://localhost:${PORT}`
/** ORGANIZER_DIR of the throwaway server. Never the live vault. */
export const VAULT_ROOT = resolve(process.env.E2E_ORGANIZER_DIR ?? process.env.ORGANIZER_DIR ?? join(tmpdir(), 'e2ee-test-vault'))
export const NEXTAUTH_SECRET = process.env.E2E_NEXTAUTH_SECRET ?? 'test-secret-test-secret-test-secret'

export const RUN_ID = process.env.E2E_RUN_ID ?? new Date().toISOString().replace(/[:.]/g, '-')
export const ARTIFACTS_ROOT = resolve(process.env.E2E_ARTIFACTS ?? join(STAGEHAND_DIR, 'artifacts'))
export const RUN_DIR = join(ARTIFACTS_ROOT, RUN_ID)

export const HEADLESS = process.env.E2E_HEADLESS === '1' || process.env.CI === '1'
/** True on CI: flagged recoveries (suspected app bugs) fail the run. */
export const STRICT_RECOVERY = process.env.E2E_STRICT_RECOVERY
  ? process.env.E2E_STRICT_RECOVERY === '1'
  : process.env.CI === '1'
/** Master switch. E2E_AI=0 forces fully deterministic runs (no key needed, no fallback, no recovery). */
/** The key is read from the environment only, never stored, printed or written to artifacts. */
export const GEMINI_API_KEY = process.env.GEMINI_API_KEY?.trim() || ''
export const AI_ENABLED = process.env.E2E_AI !== '0' && !!GEMINI_API_KEY
export const AI_CACHE = process.env.E2E_AI_CACHE !== '0'

/** Repo default (lib/geminiConfig.ts): GEMINI_MODEL, default gemini-3.8-flash. */
const GEMINI_MODEL = process.env.GEMINI_MODEL?.trim() || 'gemini-3.8-flash'
/** Model for Stagehand act/observe fallbacks. Stagehand model strings are `google/<model>`. */
export const ACT_MODEL = `google/${process.env.STAGEHAND_ACT_MODEL?.trim() || GEMINI_MODEL}` as `google/${string}`
/** Model for the recovery classifier/planner (raw @google/genai, structured JSON). Falls back to GEMINI_MODEL. */
export const RECOVERY_MODEL_ID = process.env.STAGEHAND_RECOVERY_MODEL?.trim() || GEMINI_MODEL
/** Stagehand's own recovery-time observe/act model (same family). */
export const RECOVERY_MODEL = `google/${RECOVERY_MODEL_ID}` as `google/${string}`

export const VIEWPORT = { width: 1280, height: 800 }

/** Per-step defaults. */
export const STEP_TIMEOUT_MS = Number(process.env.E2E_STEP_TIMEOUT_MS ?? 15_000)
export const AI_TIMEOUT_MS = Number(process.env.E2E_AI_TIMEOUT_MS ?? 60_000)

/** Recovery budgets (see recovery/budget.ts). */
export const BUDGET = {
  perStep: Number(process.env.E2E_RECOVERY_PER_STEP ?? 2),
  perTest: Number(process.env.E2E_RECOVERY_PER_TEST ?? 5),
  perRun: Number(process.env.E2E_RECOVERY_PER_RUN ?? 25),
  perRunMs: Number(process.env.E2E_RECOVERY_MAX_MS ?? 10 * 60_000),
}

/** Tag selection: E2E_TAGS="@smoke,@ui" (any-of), E2E_SKIP_TAGS defaults to the ones a runner can't do. */
export const TAGS_INCLUDE = (process.env.E2E_TAGS ?? '').split(',').map((s) => s.trim()).filter(Boolean)
export const TAGS_EXCLUDE = (process.env.E2E_SKIP_TAGS ?? '@manual,@harness').split(',').map((s) => s.trim()).filter(Boolean)
