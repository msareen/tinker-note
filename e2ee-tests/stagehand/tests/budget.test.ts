import { describe, expect, test } from 'bun:test'
import { RecoveryBudget } from '../lib/recovery/budget.ts'

const limits = { perStep: 2, perTest: 3, perRun: 4, perRunMs: 1000 }

describe('RecoveryBudget', () => {
  test('per-step cap', () => {
    const b = new RecoveryBudget(limits)
    expect(b.check(0).ok).toBe(true)
    expect(b.check(2).ok).toBe(false)
    expect(b.check(2).reason).toContain('step')
  })

  test('per-test cap resets on nextTest but run cap is shared', () => {
    const b = new RecoveryBudget(limits)
    b.consume(); b.consume(); b.consume()
    expect(b.check(0).reason).toContain('test')
    const t2 = b.nextTest()
    expect(t2.check(0).ok).toBe(true)
    t2.consume()
    expect(t2.used).toEqual({ test: 1, run: 4 })
    expect(t2.check(0).reason).toContain('run')
  })

  test('wall-clock cap', () => {
    let t = 0
    const b = new RecoveryBudget(limits, () => t)
    expect(b.check(0).ok).toBe(true)
    t = 1500
    expect(b.check(0).reason).toContain('time')
  })
})
