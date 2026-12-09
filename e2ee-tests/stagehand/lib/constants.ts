/** Test constants lifted from gherkins/00-conventions.md. */
export const VAULT_PASSWORD = 'correct horse battery staple'
export const NEW_VAULT_PASSWORD = 'new vault password 2'
export const WRONG_PASSWORD = 'wrong password here'
/** What a recovery key looks like on screen (base32, hyphen groups). */
export const RECOVERY_KEY_RE = /\b[A-Z2-7]{4}(?:-[A-Z2-7]{1,4}){3,}\b/
export const ENVELOPE_HEAD_RE = /^---\ntnk:/

/** Verified UI strings (00-conventions.md section 6). Keep selectors in suites pointed at these. */
export const UI = {
  createVaultHeading: 'Create your vault',
  createVaultButton: 'Create vault',
  recoveryHeading: 'Save your recovery key',
  recoveryAck: "I've saved this recovery key somewhere safe.",
  unlockHeading: 'Unlock your vault',
  unlockButton: 'Unlock',
  wrongPassword: 'Incorrect password',
  skipEncryption: 'Not now — keep using notes without encryption',
  mismatch: "Passwords don't match.",
  tooShort: 'At least 12 characters.',
  useRecoveryKey: 'Use recovery key instead',
  resetAndUnlock: 'Reset & unlock',
  vaultPasswordReset: 'Vault Password reset',
  incorrectRecoveryKey: 'Incorrect recovery key',
} as const
