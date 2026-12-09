import { describe, expect, test } from 'bun:test'
import { allowedStrategies, classify, guardAiAction, planStrategy, rephrase } from '../lib/recovery/classify.ts'
import { AssertionFailure, isAssertionFailure } from '../lib/recovery/types.ts'
import { cleanProbe, evidence } from './helpers.ts'

describe('classify', () => {
  test('assertion is never recoverable', () => {
    const c = classify(evidence({ error: { name: 'AssertionFailure', message: 'expected 1 got 2' } }))
    expect(c.category).toBe('assertion')
  })

  test('5xx beats everything else: an overlay does not hide an app bug', () => {
    const c = classify(
      evidence({
        probe: cleanProbe({ modalText: 'Something went wrong' }),
        network: [{ url: '/api/files', method: 'POST', status: 500, injected: false }],
      }),
    )
    expect(c.category).toBe('app-bug')
    expect(c.suspectedAppBug).toBe(true)
  })

  test('injected faults are not app bugs', () => {
    const c = classify(evidence({ network: [{ url: '/api/vault', method: 'PUT', status: 500, injected: true }] }))
    expect(c.category).not.toBe('app-bug')
  })

  test('4xx API answers are normal, 409 allowed or not', () => {
    const c = classify(evidence({ network: [{ url: '/api/files', method: 'POST', status: 409, injected: false }] }))
    expect(c.category).toBe('element-missing')
  })

  test('allowStatuses lets a step knowingly provoke a 5xx', () => {
    const c = classify(evidence({ network: [{ url: '/x', method: 'GET', status: 500, injected: false }] }), { allowStatuses: [500] })
    expect(c.category).not.toBe('app-bug')
  })

  test('uncaught page error is an app bug', () => {
    expect(classify(evidence({ pageErrors: ['TypeError: x is undefined'] })).category).toBe('app-bug')
  })

  test('benign console noise is ignored, real console errors lower confidence on missing elements', () => {
    expect(classify(evidence({ consoleErrors: ['Failed to load resource: the server responded with a status of 404'] })).suspectedAppBug).toBe(false)
    const c = classify(evidence({ consoleErrors: ['Error: decrypt failed for note'] }))
    expect(c.category).toBe('element-missing')
    expect(c.suspectedAppBug).toBe(true)
  })

  test('unexpected native dialog', () => {
    const c = classify(evidence({ dialogs: [{ type: 'confirm', message: 'Delete?', answer: false, expected: false }] }))
    expect(c.category).toBe('unexpected-dialog')
  })

  test('lock screen when unlocked was expected = vault-relock; expected lock is not', () => {
    const probe = cleanProbe({ lockScreen: true })
    expect(classify(evidence({ probe })).category).toBe('vault-relock')
    expect(classify(evidence({ probe }), { unlocked: false }).category).not.toBe('vault-relock')
  })

  test('login page = session-expired', () => {
    expect(classify(evidence({ probe: cleanProbe({ onLogin: true, path: '/login' }) })).category).toBe('session-expired')
  })

  test('loading => slow-load; modal => stale-overlay unless expected', () => {
    expect(classify(evidence({ probe: cleanProbe({ loading: true }) })).category).toBe('slow-load')
    expect(classify(evidence({ probe: cleanProbe({ modalText: 'Settings' }) })).category).toBe('stale-overlay')
    expect(classify(evidence({ probe: cleanProbe({ modalText: 'Settings' }) }), { modal: true }).category).toBe('element-missing')
  })

  test('toast + interception error = toast-overlay', () => {
    const c = classify(evidence({ error: { name: 'Error', message: 'click intercepted by another element' }, probe: cleanProbe({ toastText: 'a.md deleted successfully' }) }))
    expect(c.category).toBe('toast-overlay')
  })

  test('wrong path = navigation-drift', () => {
    expect(classify(evidence({ probe: cleanProbe({ path: '/discover' }) }), { path: '/editor' }).category).toBe('navigation-drift')
  })

  test('nothing matches = unknown', () => {
    const c = classify(evidence({ error: { name: 'Error', message: 'weird' } }))
    expect(c.category).toBe('unknown')
    expect(c.confidence).toBe('low')
  })
})

describe('plan / guards', () => {
  test('escalates along the plan and clamps', () => {
    expect(planStrategy('vault-relock', 1)).toBe('reunlock-vault')
    expect(planStrategy('vault-relock', 2)).toBe('reload-restore')
    expect(planStrategy('vault-relock', 9)).toBe('reload-restore')
    expect(planStrategy('app-bug', 1)).toBe('abort')
    expect(planStrategy('assertion', 1)).toBe('abort')
  })

  test('LLM-selectable strategies are a closed set', () => {
    expect(allowedStrategies('stale-overlay')).toContain('dismiss-overlay')
    expect(allowedStrategies('stale-overlay')).not.toContain('rephrase-retry')
    expect(allowedStrategies('app-bug')).toEqual(['abort'])
  })

  test('guardAiAction refuses destructive controls the step did not ask for', () => {
    expect(guardAiAction('Click the Delete button').ok).toBe(false)
    expect(guardAiAction('Click "Decrypt and disable"').ok).toBe(false)
    expect(guardAiAction('Click the Close button').ok).toBe(true)
    expect(guardAiAction('Click Delete in the Note actions menu', 'delete the note from the menu').ok).toBe(true)
  })

  test('rephrase changes the instruction every attempt', () => {
    const a = rephrase('click Save', 1)
    const b = rephrase('click Save', 2)
    expect(a).not.toBe('click Save')
    expect(a).not.toBe(b)
  })

  test('isAssertionFailure recognises our class and bun/node assertion errors', () => {
    expect(isAssertionFailure(new AssertionFailure('x'))).toBe(true)
    expect(isAssertionFailure(Object.assign(new Error('x'), { code: 'ERR_ASSERTION' }))).toBe(true)
    expect(isAssertionFailure(new Error('timeout'))).toBe(false)
  })
})
