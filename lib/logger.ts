export function logApi(
  method: string,
  path: string,
  user?: string,
  status?: number,
  error?: string
) {
  const timestamp = new Date().toISOString()
  const userPart = user ? ` [User: ${user}]` : ''
  const statusPart = status ? ` [Status: ${status}]` : ''
  const errorPart = error ? ` [Error: ${error}]` : ''
  
  console.log(`[${timestamp}] ${method} ${path}${userPart}${statusPart}${errorPart}`)
}

/**
 * Detail that names notes or what a user searched for. Off by default: the
 * server log is read by whoever runs the box and often shipped elsewhere, and
 * "who opened which note" is not something it needs to hold. Set
 * `LOG_LEVEL=debug` while diagnosing.
 */
export function logDebug(method: string, detail: string, user?: string) {
  if (process.env.LOG_LEVEL?.toLowerCase() !== 'debug') return
  logApi(method, detail, user)
}

export function logError(
  method: string,
  path: string,
  user: string | undefined,
  err: unknown
) {
  const message = err instanceof Error ? err.message : 'Unknown error'
  logApi(method, path, user, 500, message)
  if (err instanceof Error && err.stack) {
    console.error(err.stack)
  }
}
