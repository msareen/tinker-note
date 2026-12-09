/**
 * Rule-based failure classification. Pure: evidence in, classification out.
 *
 * Ordering encodes the safety rule: signals that the APP is at fault are checked
 * before signals that merely get in the way of the test, so a recovery can never
 * paper over a genuine bug by being "helpful".
 */
import {
  isAssertionFailure,
  type Classification,
  type Evidence,
  type FailureCategory,
  type NetRecord,
  type RecoveryStrategy,
  type StepExpectation,
} from './types.ts'

const TIMEOUT_RE = /timed? ?out|timeout|waiting for|not found|no element|did not appear|could not (find|locate)|failed to find/i
const OBSCURED_RE = /intercept|obscured|covered|not clickable|another element|overlay|pointer-events/i
// Console noise that is not an app bug.
const BENIGN_CONSOLE_RE = /favicon|ResizeObserver loop|Download the React DevTools|\[Fast Refresh\]|\[HMR\]|manifest|service ?worker|workbox|Failed to load resource: the server responded with a status of 4\d\d/i

/** Failures worth calling an app bug: 5xx or a transport failure we didn't inject. 4xx are normal API answers. */
export function appFaultNetwork(net: NetRecord[], allow: number[] = []): NetRecord[] {
  return net.filter((n) => !n.injected && (n.status >= 500 || n.status === 0) && !allow.includes(n.status))
}

export function appFaultConsole(lines: string[]): string[] {
  return lines.filter((l) => !BENIGN_CONSOLE_RE.test(l))
}

export function classify(ev: Evidence, expect: StepExpectation = {}): Classification {
  const reasons: string[] = []
  const done = (category: FailureCategory, confidence: Classification['confidence'], suspectedAppBug = false): Classification => ({
    category,
    confidence,
    reasons,
    suspectedAppBug,
    source: 'rules',
  })
  const msg = ev.error.message ?? ''
  const probe = ev.probe
  const unlockedExpected = expect.unlocked !== false

  if (isAssertionFailure({ name: ev.error.name })) {
    reasons.push(`error is an assertion (${ev.error.name})`)
    return done('assertion', 'high')
  }

  const faults = appFaultNetwork(ev.network, expect.allowStatuses)
  const pageErrs = ev.pageErrors
  const consoleErrs = appFaultConsole(ev.consoleErrors)
  if (faults.length || pageErrs.length) {
    for (const f of faults.slice(0, 3)) reasons.push(`${f.method} ${f.url} -> ${f.status || 'network failure'}`)
    for (const p of pageErrs.slice(0, 2)) reasons.push(`uncaught page error: ${p.slice(0, 160)}`)
    return done('app-bug', 'high', true)
  }

  const unexpectedDialog = ev.dialogs.find((d) => !d.expected)
  if (unexpectedDialog) {
    reasons.push(`unexpected native ${unexpectedDialog.type}: "${unexpectedDialog.message.slice(0, 120)}"`)
    // The harness already cancelled it safely; whether the APP should have shown it is a test question.
    return done('unexpected-dialog', 'high', true)
  }

  if (probe) {
    if (probe.onLogin && expect.path !== '/login') {
      reasons.push('page is /login')
      return done('session-expired', 'high', true)
    }
    if (probe.lockScreen && unlockedExpected) {
      reasons.push('lock screen visible while the step expected an unlocked vault')
      return done('vault-relock', 'high', true)
    }
    if (probe.vaultUnreachable) {
      reasons.push('"Couldn\'t reach your vault" screen')
      return done('slow-load', 'medium', true)
    }
    if (probe.loading) {
      reasons.push('loading indicator still visible')
      return done('slow-load', 'high')
    }
    if (probe.modalText && !expect.modal) {
      reasons.push(`unexpected modal: "${probe.modalText.slice(0, 100)}"`)
      return done('stale-overlay', 'high')
    }
    if (probe.toastText && OBSCURED_RE.test(msg)) {
      reasons.push(`toast "${probe.toastText.slice(0, 80)}" and error mentions interception`)
      return done('toast-overlay', 'medium')
    }
    if (expect.path && probe.path !== expect.path) {
      reasons.push(`path ${probe.path} != expected ${expect.path}`)
      return done('navigation-drift', 'high')
    }
  }

  if (OBSCURED_RE.test(msg)) {
    reasons.push('error mentions the target is covered/intercepted, but no overlay was identified')
    return done('stale-overlay', 'low')
  }
  if (TIMEOUT_RE.test(msg)) {
    reasons.push('target not found / timed out on an otherwise normal page')
    // A clean page with console errors is more likely an app problem than a flaky selector.
    if (consoleErrs.length) {
      reasons.push(`console errors: ${consoleErrs[0]!.slice(0, 140)}`)
      return done('element-missing', 'low', true)
    }
    return done('element-missing', 'medium')
  }
  reasons.push('no rule matched')
  return done('unknown', 'low')
}

/** First strategy to try, and what to escalate to on later attempts. Pure lookup. */
const PLAN: Record<FailureCategory, RecoveryStrategy[]> = {
  assertion: ['abort'],
  'app-bug': ['abort'],
  'unexpected-dialog': ['abort'], // the dialog itself is evidence; we do not retry through it
  'vault-relock': ['reunlock-vault', 'reload-restore'],
  'session-expired': ['reauth-session', 'reload-restore'],
  'stale-overlay': ['dismiss-overlay', 'reload-restore'],
  'toast-overlay': ['wait-and-retry', 'dismiss-overlay'],
  'navigation-drift': ['renavigate', 'reload-restore'],
  'slow-load': ['wait-and-retry', 'reload-restore'],
  'element-missing': ['reobserve-replan', 'rephrase-retry'],
  unknown: ['reobserve-replan', 'rephrase-retry'],
}

export function planStrategy(category: FailureCategory, attempt: number): RecoveryStrategy {
  const list = PLAN[category]
  return list[Math.min(attempt - 1, list.length - 1)] ?? 'abort'
}

/** Strategies an LLM classifier may select for each category (it can never pick outside this set). */
export function allowedStrategies(category: FailureCategory): RecoveryStrategy[] {
  return [...new Set(PLAN[category])]
}

/** Deterministic rephrasings so a retry is not the identical prompt. */
export function rephrase(instruction: string, attempt: number): string {
  switch (attempt) {
    case 1:
      return `${instruction} (use only elements that are currently visible; if the target is off-screen, scroll it into view first)`
    case 2:
      return `Look at the accessibility tree and find the single control that best matches this goal, then do it exactly once: ${instruction}`
    default:
      return `${instruction} (previous attempts failed; re-read the page carefully before acting)`
  }
}

/**
 * Recovery AI may only dismiss / navigate / unlock. Any candidate action whose
 * description names a data-changing control is rejected unless the step's own
 * instruction already asked for it.
 */
const DESTRUCTIVE_RE = /\b(delete|remove|discard|disable|decrypt|encrypt now|rotate|sign ?out|log ?out|reset|revoke|empty|erase|overwrite|publish|share|unshare|confirm and|create vault|decrypt and disable)\b/i
export function guardAiAction(description: string, stepInstruction = ''): { ok: boolean; reason?: string } {
  const m = description.match(DESTRUCTIVE_RE)
  if (!m) return { ok: true }
  const word = m[0].toLowerCase()
  if (stepInstruction.toLowerCase().includes(word)) return { ok: true }
  return { ok: false, reason: `recovery refused a candidate action mentioning "${word}": ${description.slice(0, 120)}` }
}

export { isAssertionFailure }
