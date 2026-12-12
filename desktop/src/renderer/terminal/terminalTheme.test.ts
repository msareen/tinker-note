import { describe, expect, test } from 'bun:test'
import { luminance, terminalTheme } from './terminalStore'

describe('terminal theme', () => {
  test('luminance tells light from dark', () => {
    expect(luminance('#ffffff')).toBeCloseTo(1, 2)
    expect(luminance('#000')).toBe(0)
    expect(luminance('#f3f1f8')).toBeGreaterThan(0.8)
    expect(luminance('#1b1723')).toBeLessThan(0.05)
    expect(luminance('not a colour')).toBe(0)
  })

  const contrast = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
    return (hi + 0.05) / (lo + 0.05)
  }

  test('on every light app background, every ANSI colour is readable', () => {
    for (const bg of ['#f3f1f8', '#ffffff', '#edcf96']) {
      const t = terminalTheme(bg, '#1c1826', '#6d4aeb') as Record<string, string>
      for (const k of Object.keys(t).filter((k) => /^(bright)?(black|red|green|yellow|blue|magenta|cyan|white)$/i.test(k))) {
        expect(contrast(t[k], bg)).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  test('on dark backgrounds the dark palette keeps its colours readable', () => {
    for (const bg of ['#1b1723', '#111111', '#000000']) {
      const t = terminalTheme(bg, '#e8e6f0', '#8b74f9') as Record<string, string>
      for (const k of ['red', 'green', 'yellow', 'blue', 'cyan', 'white']) expect(contrast(t[k], bg)).toBeGreaterThanOrEqual(4.5)
    }
  })
})
