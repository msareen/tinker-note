import { describe, expect, test } from 'bun:test'
import { matchesShortcut, parseShortcut } from './shortcuts'

const ev = (o: Partial<Parameters<typeof matchesShortcut>[0]>) => ({ ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, key: '', code: '', ...o })

describe('parseShortcut', () => {
  test('modifiers and a key', () => {
    expect(parseShortcut('Ctrl+Shift+P')).toEqual({ ctrl: true, shift: true, alt: false, meta: false, match: { by: 'key', value: 'p' } })
    expect(parseShortcut('Cmd+Alt+K')).toMatchObject({ meta: true, alt: true, ctrl: false })
  })

  test('punctuation and digits are matched by physical key', () => {
    expect(parseShortcut('Ctrl+`')?.match).toEqual({ by: 'code', value: 'Backquote' })
    expect(parseShortcut('Ctrl+1')?.match).toEqual({ by: 'code', value: 'Digit1' })
    expect(parseShortcut('Ctrl+\\')?.match).toEqual({ by: 'code', value: 'Backslash' })
  })

  test('named keys keep their name', () => {
    expect(parseShortcut('Alt+ArrowUp')?.match).toEqual({ by: 'key', value: 'ArrowUp' })
    expect(parseShortcut('F5')?.match).toEqual({ by: 'key', value: 'F5' })
  })

  test('a literal plus key', () => {
    expect(parseShortcut('Ctrl++')).toMatchObject({ ctrl: true, match: { by: 'key', value: '+' } })
  })

  test('rejects an empty spec, only modifiers, or two keys', () => {
    expect(parseShortcut('')).toBeNull()
    expect(parseShortcut('Ctrl+Shift')).toBeNull()
    expect(parseShortcut('Ctrl+A+B')).toBeNull()
    expect(parseShortcut('Ctrl+')).toBeNull()
  })
})

describe('matchesShortcut', () => {
  const backtick = parseShortcut('Ctrl+`')!
  const newTerm = parseShortcut('Ctrl+Shift+`')!
  const palette = parseShortcut('Ctrl+Shift+P')!

  test('Ctrl+` and Ctrl+Shift+` are told apart', () => {
    const plain = ev({ ctrlKey: true, code: 'Backquote', key: '`' })
    const shifted = ev({ ctrlKey: true, shiftKey: true, code: 'Backquote', key: '~' })
    expect(matchesShortcut(plain, backtick)).toBe(true)
    expect(matchesShortcut(plain, newTerm)).toBe(false)
    expect(matchesShortcut(shifted, newTerm)).toBe(true)
    expect(matchesShortcut(shifted, backtick)).toBe(false)
  })

  test('letters ignore case (shift makes the key uppercase)', () => {
    expect(matchesShortcut(ev({ ctrlKey: true, shiftKey: true, key: 'P' }), palette)).toBe(true)
    expect(matchesShortcut(ev({ ctrlKey: true, shiftKey: true, key: 'p' }), palette)).toBe(true)
    expect(matchesShortcut(ev({ ctrlKey: true, key: 'p' }), palette)).toBe(false)
  })

  test('extra modifiers prevent a match', () => {
    expect(matchesShortcut(ev({ ctrlKey: true, altKey: true, code: 'Backquote' }), backtick)).toBe(false)
    expect(matchesShortcut(ev({ ctrlKey: true, metaKey: true, code: 'Backquote' }), backtick)).toBe(false)
  })
})
