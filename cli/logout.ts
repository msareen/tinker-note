/**
 * Helpers for `tinkernote logout`: removing saved credentials from an env file
 * without touching anything else the user put there.
 *
 * Kept free of I/O beyond the one file it's given, so the line handling is
 * testable on its own (`logout.test.ts`).
 */

import fs from 'node:fs'

/** Every variable that holds (part of) a credential. `TINKER_TOKEN` is the
 *  packed key; the other four are the pre-token form. */
export const CREDENTIAL_VARS = [
  'TINKER_TOKEN',
  'TINKER_API_URL',
  'TINKER_EMAIL',
  'TINKER_KEY_ID',
  'TINKER_PRIVATE_KEY',
] as const

/** The variable name a `KEY=value` line assigns, or `undefined` for a comment,
 *  blank or malformed line. Matches what `parseEnvFile` accepts. */
function lineKey(line: string): string | undefined {
  const trimmed = line.trim()
  if (!trimmed || trimmed.startsWith('#')) return undefined
  const eq = trimmed.indexOf('=')
  return eq < 0 ? undefined : trimmed.slice(0, eq).trim()
}

/**
 * Removes every credential assignment from an env file's text.
 *
 * Returns the remaining text, or `null` when nothing but comments and blank
 * lines would be left (the file `auth` writes is exactly that), meaning the
 * whole file can go.
 */
export function stripCredentials(text: string): string | null {
  const creds = new Set<string>(CREDENTIAL_VARS)
  const kept = text.split('\n').filter((line) => {
    const key = lineKey(line)
    return key === undefined || !creds.has(key)
  })
  if (!kept.some((line) => lineKey(line) !== undefined)) return null
  return kept.join('\n')
}

/** Whether an env file's text assigns any credential variable. */
export function hasCredentials(text: string): boolean {
  const creds = new Set<string>(CREDENTIAL_VARS)
  return text.split('\n').some((line) => {
    const key = lineKey(line)
    return key !== undefined && creds.has(key)
  })
}

/**
 * Clears the credentials from `file`: deletes it when nothing else is left,
 * otherwise rewrites it without them. Returns what happened, or `'none'` if
 * the file is missing or holds no credentials.
 */
export function clearCredentialFile(file: string): 'deleted' | 'rewritten' | 'none' {
  let text: string
  try {
    text = fs.readFileSync(file, 'utf-8')
  } catch {
    return 'none'
  }
  if (!hasCredentials(text)) return 'none'
  const remaining = stripCredentials(text)
  if (remaining === null) {
    fs.unlinkSync(file)
    return 'deleted'
  }
  fs.writeFileSync(file, remaining, { mode: 0o600 })
  return 'rewritten'
}
