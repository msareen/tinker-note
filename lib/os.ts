/**
 * Detects if the current operating system is macOS.
 */
export function isMac(): boolean {
  if (typeof window === 'undefined') return false
  return /Mac|iPod|iPhone|iPad/.test(navigator.platform) || 
         (navigator.userAgent.includes('Mac') && 'ontouchend' in document)
}

/**
 * Returns the correct modifier key name based on the OS.
 * @returns 'Cmd' for Mac, 'Ctrl' for others.
 */
export function getModifierKey(): string {
  return isMac() ? 'Cmd' : 'Ctrl'
}
