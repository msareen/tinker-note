import { describe, expect, test } from 'bun:test'
import { buildPrompt, evidenceDigest, parseVerdict, redact } from '../lib/recovery/provider.ts'
import { evidence } from './helpers.ts'

const cats = ['stale-overlay', 'app-bug', 'unknown']
const strats = ['dismiss-overlay', 'abort']

describe('provider helpers (no key, no network)', () => {
  test('parseVerdict accepts valid JSON, fences, and rejects anything outside the closed sets', () => {
    expect(parseVerdict('{"category":"stale-overlay","strategy":"dismiss-overlay","reasoning":"modal"}', cats, strats)?.strategy).toBe('dismiss-overlay')
    expect(parseVerdict('```json\n{"category":"app-bug","strategy":"abort"}\n```', cats, strats)?.category).toBe('app-bug')
    expect(parseVerdict('{"category":"delete-everything","strategy":"abort"}', cats, strats)).toBeNull()
    expect(parseVerdict('{"category":"unknown","strategy":"click-delete"}', cats, strats)).toBeNull()
    expect(parseVerdict('not json', cats, strats)).toBeNull()
  })

  test('redact strips tokens and the configured key', () => {
    process.env.GEMINI_API_KEY = 'AIzaSyFAKEFAKEFAKEFAKEFAKEFAKE12345'
    const out = redact('key AIzaSyFAKEFAKEFAKEFAKEFAKEFAKE12345 and tnk_abcdefghijklmnopqrstuvwxyz0123')
    expect(out).not.toContain('FAKEFAKE')
    expect(out).not.toContain('tnk_abcdef')
    delete process.env.GEMINI_API_KEY
  })

  test('prompt carries the closed sets and the evidence', () => {
    const p = buildPrompt({ evidence: evidence(), instruction: 'click Save', allowedCategories: ['unknown'], allowedStrategies: ['abort'] })
    expect(p).toContain('Allowed strategies: abort')
    expect(p).toContain('click Save')
    expect(evidenceDigest(evidence({ bodyText: 'x'.repeat(10_000) })).length).toBeLessThan(4000)
  })
})
