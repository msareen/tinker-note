/**
 * Whether saving `next` as the server address needs the user's native confirmation. Only a change to a
 * different, non-empty server does: disconnecting (`''`), saving the address already in use, and a
 * patch that does not touch it are all ordinary settings.
 */
export function serverChangeNeedsConfirmation(current: string, next: string | undefined): next is string {
  return !!next && next !== current
}
