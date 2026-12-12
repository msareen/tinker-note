/**
 * Keyboard shortcuts for plugin commands, written the way the app writes them: `Ctrl+Shift+P`,
 * ``Ctrl+` ``. Modifiers must match exactly (Ctrl+` does not fire for Ctrl+Shift+`), and
 * punctuation is matched by physical key (`e.code`) so it works on every keyboard layout that has it.
 */
export interface ParsedShortcut {
  ctrl: boolean
  shift: boolean
  alt: boolean
  meta: boolean
  /** How the key is compared: `code` for punctuation and digits, `key` (lowercased) otherwise. */
  match: { by: 'code' | 'key'; value: string }
}

type KeyEventLike = Pick<KeyboardEvent, 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey' | 'key' | 'code'>

const PUNCTUATION: Record<string, string> = {
  '`': 'Backquote',
  '-': 'Minus',
  '=': 'Equal',
  '[': 'BracketLeft',
  ']': 'BracketRight',
  ';': 'Semicolon',
  "'": 'Quote',
  ',': 'Comma',
  '.': 'Period',
  '/': 'Slash',
  '\\': 'Backslash',
}

const MODIFIERS: Record<string, 'ctrl' | 'shift' | 'alt' | 'meta'> = {
  ctrl: 'ctrl',
  control: 'ctrl',
  shift: 'shift',
  alt: 'alt',
  option: 'alt',
  meta: 'meta',
  cmd: 'meta',
  command: 'meta',
}

/** Parses a shortcut, or returns null when it has no key or more than one. */
export function parseShortcut(spec: string): ParsedShortcut | null {
  const out: ParsedShortcut = { ctrl: false, shift: false, alt: false, meta: false, match: { by: 'key', value: '' } }
  let key: string | null = null
  // A literal "+" key would be written "Ctrl++": split on "+" keeping an empty trailing token as "+".
  const tokens = spec.split('+').map((t) => t.trim())
  if (tokens.length >= 2 && tokens[tokens.length - 1] === '' && tokens[tokens.length - 2] === '') tokens.splice(-2, 2, '+')
  for (const token of tokens) {
    if (token === '') return null
    const mod = MODIFIERS[token.toLowerCase()]
    if (mod) {
      out[mod] = true
    } else {
      if (key !== null) return null
      key = token
    }
  }
  if (key === null) return null
  if (PUNCTUATION[key]) out.match = { by: 'code', value: PUNCTUATION[key] }
  else if (/^[0-9]$/.test(key)) out.match = { by: 'code', value: `Digit${key}` }
  else out.match = { by: 'key', value: key.length === 1 ? key.toLowerCase() : key }
  return out
}

export function matchesShortcut(e: KeyEventLike, p: ParsedShortcut): boolean {
  if (e.ctrlKey !== p.ctrl || e.shiftKey !== p.shift || e.altKey !== p.alt || e.metaKey !== p.meta) return false
  if (p.match.by === 'code') return e.code === p.match.value
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
  return key === p.match.value
}
