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
