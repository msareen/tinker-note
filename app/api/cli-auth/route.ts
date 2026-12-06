import { NextResponse } from 'next/server'

/**
 * Public capability probe for the CLI's browser login (`tinkernote auth`).
 * The CLI calls it before opening a browser, so a server without the
 * `/cli-auth` page fails fast with a clear message instead of a 404 tab.
 * Whitelisted in `proxy.ts`; returns no account data.
 */
export function GET(): NextResponse {
  return NextResponse.json({ cliAuth: 1 })
}
