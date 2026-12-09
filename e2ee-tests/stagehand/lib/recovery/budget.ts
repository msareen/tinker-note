/** Bounded recovery attempts. Pure state machine; the loop asks before every attempt. */

export interface BudgetLimits {
  perStep: number
  perTest: number
  perRun: number
  perRunMs: number
}

export interface RunState {
  used: number
  startedAt: number
}

export class RecoveryBudget {
  private test = 0
  readonly runState: RunState
  constructor(
    private limits: BudgetLimits,
    private now: () => number = Date.now,
    runState?: RunState,
  ) {
    this.runState = runState ?? { used: 0, startedAt: now() }
  }

  /** Check without consuming. `stepAttempts` = attempts already made on this step. */
  check(stepAttempts: number): { ok: boolean; reason?: string } {
    if (stepAttempts >= this.limits.perStep) return { ok: false, reason: `step budget exhausted (${this.limits.perStep})` }
    if (this.test >= this.limits.perTest) return { ok: false, reason: `test budget exhausted (${this.limits.perTest})` }
    if (this.runState.used >= this.limits.perRun) return { ok: false, reason: `run budget exhausted (${this.limits.perRun})` }
    if (this.now() - this.runState.startedAt > this.limits.perRunMs) {
      return { ok: false, reason: `run recovery time budget exhausted (${this.limits.perRunMs}ms)` }
    }
    return { ok: true }
  }

  consume(): void {
    this.test++
    this.runState.used++
  }

  /** New test: reset the per-test counter, share the run-level totals by reference. */
  nextTest(): RecoveryBudget {
    return new RecoveryBudget(this.limits, this.now, this.runState)
  }

  get used() {
    return { test: this.test, run: this.runState.used }
  }
}
