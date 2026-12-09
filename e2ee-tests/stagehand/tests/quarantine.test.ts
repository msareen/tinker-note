import { describe, expect, test } from 'bun:test'
import { decideQuarantine, selectByTags, tagPriority } from '../lib/quarantine.ts'

const today = new Date('2026-12-09T00:00:00Z')

describe('decideQuarantine', () => {
  test('none by default', () => {
    expect(decideQuarantine('01-x', ['@ui'], {}, undefined, today).kind).toBe('none')
  })
  test('file entry, default mode is run', () => {
    const d = decideQuarantine('01-x', [], { '01-x': { reason: 'flaky toast', expires: '2027-01-01' } }, undefined, today)
    expect(d).toEqual({ kind: 'quarantined', mode: 'run', reason: 'flaky toast' })
  })
  test('expired entries become failures so quarantine cannot rot', () => {
    expect(decideQuarantine('01-x', [], { '01-x': { reason: 'r', expires: '2026-01-01' } }, undefined, today).kind).toBe('expired')
    expect(decideQuarantine('01-x', [], { '01-x': { reason: 'r', expires: 'garbage' } }, undefined, today).kind).toBe('expired')
  })
  test('inline and @pending', () => {
    expect(decideQuarantine('x', [], {}, 'why', today).kind).toBe('quarantined')
    const p = decideQuarantine('x', ['@pending'], {}, undefined, today)
    expect(p.kind).toBe('quarantined')
  })
})

describe('selectByTags', () => {
  test('include is any-of, exclude wins', () => {
    expect(selectByTags(['@smoke', '@ui'], ['@smoke'], []).run).toBe(true)
    expect(selectByTags(['@ui'], ['@smoke'], []).run).toBe(false)
    expect(selectByTags(['@smoke', '@manual'], ['@smoke'], ['@manual']).run).toBe(false)
    expect(selectByTags(['@ui'], [], ['@manual']).run).toBe(true)
  })
  test('smoke sorts first', () => {
    expect(tagPriority(['@smoke', '@ui'])).toBeLessThan(tagPriority(['@ui']))
  })
})
