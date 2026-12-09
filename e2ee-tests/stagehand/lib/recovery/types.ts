/** Shared types for failure recovery. Pure (no browser, no Stagehand import). */

export type FailureCategory =
  | 'assertion' // a deterministic check failed: NEVER recoverable
  | 'app-bug' // server 5xx / uncaught page error / console error: NEVER recoverable
  | 'unexpected-dialog' // a native alert/confirm/prompt nobody queued an answer for
  | 'vault-relock' // lock screen showing while the step expected an unlocked vault
  | 'session-expired' // bounced to /login mid-test
  | 'stale-overlay' // a modal/dialog/popover left over from an earlier step blocks the page
  | 'toast-overlay' // a toast covers the target
  | 'navigation-drift' // wrong URL / wrong screen
  | 'slow-load' // "Checking vault…"/spinner still showing
  | 'element-missing' // target not found on an otherwise sane page
  | 'unknown'

export type RecoveryStrategy =
  | 'dismiss-overlay'
  | 'reunlock-vault'
  | 'reauth-session'
  | 'reload-restore'
  | 'renavigate'
  | 'wait-and-retry'
  | 'reobserve-replan'
  | 'rephrase-retry'
  | 'abort'

/** Categories where AI/any recovery is forbidden. */
export const NEVER_RECOVER: ReadonlySet<FailureCategory> = new Set(['assertion', 'app-bug'])

export interface NetRecord {
  url: string
  method: string
  status: number // 0 = transport failure
  injected: boolean // produced by our own fault injection (c.failRequests)
  error?: string
}

export interface DialogRecord {
  type: 'alert' | 'confirm' | 'prompt'
  message: string
  answer: string | boolean | null
  /** false = nobody queued an answer for this dialog (harness applied the safe default: cancel). */
  expected: boolean
}

/** What the in-page probe script returns (deterministic DOM facts, no model involved). */
export interface DomProbe {
  path: string
  lockScreen: boolean // "Unlock your vault" visible
  createVaultScreen: boolean // "Create your vault" visible
  vaultUnreachable: boolean // "Couldn't reach your vault"
  loading: boolean // "Checking vault…" / aria-busy / spinner text
  onLogin: boolean
  modalText: string | null // text of the topmost [role=dialog]/[aria-modal]
  toastText: string | null
}

export interface Evidence {
  stepName: string
  error: { name: string; message: string }
  url: string
  title: string
  probe: DomProbe | null
  bodyText: string // trimmed
  snapshot?: string // accessibility tree
  consoleErrors: string[]
  pageErrors: string[]
  network: NetRecord[] // failures only
  dialogs: DialogRecord[]
  serverLog: string[]
  screenshotPath?: string
  files: Record<string, string> // artifact files written (relative to run dir)
}

/** What the step promised about the world. Used to decide whether a lock screen / modal is "unexpected". */
export interface StepExpectation {
  /** Vault should be unlocked (editor visible). Default true after the first unlock. */
  unlocked?: boolean
  /** A modal/dialog is part of the expected flow of this step. */
  modal?: boolean
  /** URL path the step should end on (e.g. "/editor"). */
  path?: string
  /** Request statuses the step knowingly provokes (e.g. 409 on a duplicate create). */
  allowStatuses?: number[]
}

export interface Classification {
  category: FailureCategory
  confidence: 'high' | 'medium' | 'low'
  reasons: string[]
  /** Evidence suggests the app itself misbehaved; if a recovery "fixes" it anyway it must be flagged. */
  suspectedAppBug: boolean
  source: 'rules' | 'llm'
}

export interface AttemptLog {
  attempt: number
  category: FailureCategory
  strategy: RecoveryStrategy
  source: 'rules' | 'llm'
  note: string
  ok: boolean
  durationMs: number
  error?: string
}

export interface RecoveryOutcome {
  outcome: 'recovered' | 'failed' | 'skipped'
  attempts: AttemptLog[]
  /** Recovered, but the evidence says the app may have been at fault. Surfaced in the report, fails runs in strict mode. */
  flagged: boolean
  flagReasons: string[]
  reason?: string
}

/** Thrown by deterministic assertions. The recovery loop refuses these by type, not by message. */
export class AssertionFailure extends Error {
  readonly isAssertion = true
  constructor(message: string) {
    super(message)
    this.name = 'AssertionFailure'
  }
}

export function isAssertionFailure(err: unknown): boolean {
  if (err instanceof AssertionFailure) return true
  const e = err as { isAssertion?: boolean; name?: string; code?: string } | null
  // bun:test's expect() throws a JestAssertionError-ish error; treat those as assertions too.
  return !!e && (e.isAssertion === true || e.name === 'AssertionFailure' || e.code === 'ERR_ASSERTION' || /^(Jest)?AssertionError$/.test(e.name ?? '') || e.name === 'ExpectationError')
}
