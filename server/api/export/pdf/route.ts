import { sanitizePrintBody } from '@/lib/print/sanitizePrint'
import { NextRequest, NextResponse } from '@/lib/http'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir } from '@/lib/fileSystem'
import { logApi, logError } from '@/lib/logger'
import { checkRateLimit } from '@/lib/rateLimit'
import { readVault } from '@/lib/vaultStore'
import { htmlToPdf, PdfUnavailableError } from '@/lib/pdf'
import { MAX_PRINT_TITLE, pdfFileName, printHtml } from '@/lib/print/printTemplate'

/** Largest print body accepted (images travel inside it as `data:` URIs). */
const MAX_BODY_CHARS = 30 * 1024 * 1024

/**
 * POST /api/export/pdf `{ title, html, heading? }` → `application/pdf`.
 *
 * Turns a note's print body (built in the browser by `lib/print/printDocument.ts`,
 * the same document Print uses) into an A4 PDF with headless Chromium
 * (`lib/pdf.ts`). The body is sanitized again here, wrapped in the server's own
 * template and rendered with JavaScript off and the network blocked, so a
 * crafted body can't run script or make the server fetch anything.
 *
 * The body is the note's plaintext, so an end-to-end vault is refused
 * (`409 zero-knowledge`): its client makes the PDF on the device instead. Not
 * for remote MCP keys (a person exports, from the app).
 *
 * @returns the PDF; `400` bad body; `409 zero-knowledge`; `413` too large;
 *   `429` rate limit; `503 pdf-unavailable` when the server has no Chromium
 *   (the client then makes the PDF on the device).
 */
export async function POST(request: NextRequest): Promise<Response> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const email = auth.user!.email!
  logApi('POST', '/api/export/pdf', email)

  if (!checkRateLimit(`pdf-export:user:${email}`, { maxAttempts: 20, windowMs: 60_000 })) {
    return NextResponse.json({ error: 'Too many exports, try again in a minute' }, { status: 429 })
  }

  const body = (await request.json().catch(() => null)) as { title?: unknown; html?: unknown; heading?: unknown } | null
  if (!body || typeof body.title !== 'string' || typeof body.html !== 'string') {
    return NextResponse.json({ error: 'title and html are required' }, { status: 400 })
  }
  if (body.html.length > MAX_BODY_CHARS) {
    return NextResponse.json({ error: 'Note is too large to export (30 MB limit)' }, { status: 413 })
  }

  const baseDir = await getUserDataDir(email)
  const vault = await readVault(baseDir)
  if (vault && vault.access !== 'server-managed') {
    return NextResponse.json({ error: 'zero-knowledge' }, { status: 409 })
  }

  // Script, frames, forms and anything that loads from elsewhere go; SVG (diagrams) and data: images stay.
  const clean = sanitizePrintBody(body.html)
  const title = body.title.slice(0, MAX_PRINT_TITLE)
  const html = printHtml({ title, bodyHtml: clean, heading: body.heading !== false })

  try {
    const pdf = await htmlToPdf(html)
    const name = pdfFileName(title)
    return new Response(pdf as Uint8Array<ArrayBuffer>, {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${name.replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    if (err instanceof PdfUnavailableError) {
      return NextResponse.json({ error: 'pdf-unavailable', detail: err.message }, { status: 503 })
    }
    logError('POST', '/api/export/pdf', email, err)
    return NextResponse.json({ error: 'The PDF could not be made' }, { status: 500 })
  }
}
