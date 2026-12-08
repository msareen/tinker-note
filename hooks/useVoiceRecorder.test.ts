import { describe, expect, test } from 'bun:test'
import { SILENCE_PEAK_LEVEL, isSilentRecording } from './useVoiceRecorder'

describe('isSilentRecording', () => {
  const rec = (peakLevel: number | null) => ({ blob: new Blob(['x']), durationMs: 2000, peakLevel })

  test('a recording that never rose above the floor is silent', () => {
    expect(isSilentRecording(rec(0))).toBe(true)
    expect(isSilentRecording(rec(SILENCE_PEAK_LEVEL / 2))).toBe(true)
  })

  test('speech-level input is sent', () => {
    expect(isSilentRecording(rec(SILENCE_PEAK_LEVEL))).toBe(false)
    expect(isSilentRecording(rec(0.2))).toBe(false)
  })

  test('an unmetered recording is never assumed silent', () => {
    expect(isSilentRecording(rec(null))).toBe(false)
  })
})
