import { describe, expect, test } from 'bun:test'
import { ReportBuilder, exitCode, mergeReports, renderMarkdown } from '../lib/report.ts'

const mk = (strict = false) =>
  new ReportBuilder({ runId: 'r1', base: 'http://localhost:3097', strictRecovery: strict, ai: { enabled: true, actModel: 'a', recoveryModel: 'b' } })

const meta = (id: string, extra: object = {}) => ({ id, title: `title ${id}`, suite: 's', tags: ['@smoke'], ...extra })

describe('ReportBuilder', () => {
  test('statuses: passed, recovered, failed', () => {
    const b = mk()
    b.startTest(meta('A'))
    b.addStep({ name: 's1', kind: 'step', status: 'passed', via: 'det', durationMs: 5 })
    expect(b.endTest({ failed: false, durationMs: 10 }).status).toBe('passed')

    b.startTest(meta('B'))
    b.addStep({ name: 's1', kind: 'step', status: 'recovered', via: 'recovery', durationMs: 5, recovery: { attempts: [], flagged: false, flagReasons: [] } })
    expect(b.endTest({ failed: false, durationMs: 10 }).status).toBe('recovered')

    b.startTest(meta('C'))
    b.addStep({ name: 'a', kind: 'assert', status: 'failed', durationMs: 1, error: 'boom' })
    expect(b.endTest({ failed: true, durationMs: 1, error: 'boom' }).status).toBe('failed')
  })

  test('quarantined failure does not count as failed', () => {
    const b = mk()
    b.startTest(meta('Q', { quarantine: 'flaky' }))
    b.addStep({ name: 'x', kind: 'step', status: 'failed', durationMs: 1 })
    expect(b.endTest({ failed: true, durationMs: 1 }).status).toBe('quarantined-failed')
    const r = b.build()
    expect(r.totals.tests.failed).toBe(0)
    expect(exitCode(r)).toBe(0)
  })

  test('flagged recoveries only fail the run in strict mode', () => {
    for (const strict of [false, true]) {
      const b = mk(strict)
      b.startTest(meta('F'))
      b.addStep({ name: 'x', kind: 'step', status: 'recovered', durationMs: 1, recovery: { attempts: [], flagged: true, flagReasons: ['[vault-relock] x'] } })
      b.endTest({ failed: false, durationMs: 1 })
      expect(exitCode(b.build())).toBe(strict ? 3 : 0)
    }
  })

  test('markdown has the review sections', () => {
    const b = mk()
    b.startTest(meta('F'))
    b.addStep({ name: 'unlock', kind: 'step', status: 'recovered', durationMs: 1, selectorDrift: true, recovery: { attempts: [{ attempt: 1, category: 'vault-relock', strategy: 'reunlock-vault', source: 'rules', note: '', ok: true, durationMs: 1 }], flagged: true, flagReasons: ['[vault-relock] lost state'] }, evidenceDir: 'F/step-1' })
    b.endTest({ failed: false, durationMs: 1 })
    const md = renderMarkdown(b.build())
    expect(md).toContain('Flagged recoveries')
    expect(md).toContain('Selector drift')
    expect(md).toContain('F/step-1')
  })

  test('mergeReports sums totals', () => {
    const a = mk(); a.startTest(meta('A')); a.endTest({ failed: false, durationMs: 1 })
    const c = mk(); c.startTest(meta('B')); c.addStep({ name: 'x', kind: 'step', status: 'failed', durationMs: 1 }); c.endTest({ failed: true, durationMs: 1 })
    const m = mergeReports([a.build(), c.build()])
    expect(m.tests.length).toBe(2)
    expect(m.totals.tests.passed).toBe(1)
    expect(m.totals.tests.failed).toBe(1)
    expect(exitCode(m)).toBe(1)
  })
})
