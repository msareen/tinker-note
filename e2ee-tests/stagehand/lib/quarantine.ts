/**
 * Tag selection + quarantine. Pure.
 *
 * Quarantine is the escape hatch for a test that is known-bad. It is deliberately
 * noisy: a quarantined test still RUNS (mode "run") and is reported, it just can't
 * fail the run; every entry needs a reason and an expiry so it cannot rot silently.
 */

export interface QuarantineEntry {
  reason: string
  /** ISO date. After this the entry is itself a failure: fix the test or renew with a new reason. */
  expires: string
  /** "run" (default): execute, report, never fail. "skip": do not execute at all. */
  mode?: 'run' | 'skip'
  owner?: string
}

export type QuarantineFile = Record<string, QuarantineEntry>

export type QuarantineDecision =
  | { kind: 'none' }
  | { kind: 'quarantined'; mode: 'run' | 'skip'; reason: string }
  | { kind: 'expired'; reason: string; expires: string }

/** `@pending` scenarios (known app gaps/bugs) are quarantined implicitly, per 00-conventions.md. */
export function decideQuarantine(
  testId: string,
  tags: string[],
  file: QuarantineFile,
  inline: string | undefined,
  today: Date = new Date(),
): QuarantineDecision {
  const entry = file[testId]
  if (entry) {
    const exp = Date.parse(entry.expires)
    if (!Number.isFinite(exp)) return { kind: 'expired', reason: `invalid expiry "${entry.expires}"`, expires: entry.expires }
    if (exp < today.getTime()) return { kind: 'expired', reason: entry.reason, expires: entry.expires }
    return { kind: 'quarantined', mode: entry.mode ?? 'run', reason: entry.reason }
  }
  if (inline) return { kind: 'quarantined', mode: 'run', reason: inline }
  if (tags.includes('@pending')) return { kind: 'quarantined', mode: 'run', reason: '@pending: feature not built or confirmed app bug (failure is not a regression)' }
  return { kind: 'none' }
}

export function selectByTags(tags: string[], include: string[], exclude: string[]): { run: boolean; reason?: string } {
  const hit = exclude.find((t) => tags.includes(t))
  if (hit) return { run: false, reason: `excluded by tag ${hit}` }
  if (include.length && !include.some((t) => tags.includes(t))) return { run: false, reason: `no tag in [${include.join(', ')}]` }
  return { run: true }
}

/**
 * Tag implications so `E2E_TAGS=@smoke` means "smoke of any kind". Suites run in this order
 * when a runner has to pick: smoke first.
 */
export function tagPriority(tags: string[]): number {
  if (tags.includes('@smoke')) return 0
  if (tags.includes('@api')) return 1
  if (tags.includes('@ui')) return 2
  return 3
}
