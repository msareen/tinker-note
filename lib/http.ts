/**
 * Minimal, framework-free stand-ins for the handful of `next/server` helpers
 * the API handlers use, so the handlers stay plain `(Request) => Response`
 * functions that any Fetch-API server (Hono on Bun/Node/Electron) can run.
 *
 * Only what the codebase actually calls is implemented:
 *   - `NextRequest`  : a `Request` with a parsed `nextUrl`
 *   - `NextResponse` : a `Response` with the static `json()` / `redirect()`
 *                      helpers (handlers rely on `instanceof NextResponse`
 *                      to tell an auth refusal from a session)
 */

export class NextRequest extends Request {
  /** The parsed request URL (`searchParams`, `pathname`, `search`). */
  readonly nextUrl: URL

  constructor(input: Request | string | URL, init?: RequestInit) {
    super(input as RequestInfo, init)
    this.nextUrl = new URL(this.url)
  }
}

/**
 * `T` is a phantom type: it documents the JSON shape a handler returns
 * (`NextResponse<ErrorResponse>`) exactly as it did under Next.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export class NextResponse<T = unknown> extends Response {
  declare readonly __body?: T

  static json<T>(body: T, init?: ResponseInit): NextResponse<T> {
    const headers = new Headers(init?.headers)
    if (!headers.has('content-type')) headers.set('content-type', 'application/json')
    return new NextResponse<T>(JSON.stringify(body), { ...init, headers })
  }

  /** `status` defaults to 307, like Next. */
  static redirect(url: string | URL, init?: number | ResponseInit): NextResponse {
    const status = typeof init === 'number' ? init : (init?.status ?? 307)
    const headers = new Headers(typeof init === 'number' ? undefined : init?.headers)
    headers.set('location', String(url))
    return new NextResponse(null, { status, headers })
  }
}
