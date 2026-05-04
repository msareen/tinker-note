import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/apiAuth'
import {
  getUserDataDir,
  writeFile,
  FileExistsError,
  sanitizeErrorMessage,
} from '@/lib/fileSystem'
import { invalidateCache } from '@/lib/fileCache'
import { invalidateManifestCache } from '@/lib/manifest'
import { transcribeBlob, TranscribeConfigError } from '@/lib/voiceNote'
import { saveMediaFile } from '@/lib/photoNote'
import { appUrl } from '@/lib/appUrl'
import { logApi, logError } from '@/lib/logger'

/**
 * Web Share Target endpoint. Declared in `public/manifest.json` as
 * `share_target.action`. The OS share sheet POSTs multipart/form-data here
 * containing the user-shared file(s); we dispatch on MIME type:
 *   - audio/* → transcribe via Gemini, create voice/voice-…md
 *   - image/* → store in .media/, create photos/photo-…md
 * Always responds with a 303 redirect — either to the new note or to
 * /editor?shareError=… on failure (so toasts can surface in AppShell).
 */

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

function timestampStamp(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`
}

function buildFrontmatter(): string {
  return `---\ndate: ${new Date().toISOString()}\nsource: share-target\n---\n\n`
}

async function writeWithSuffix(
  baseRel: string,
  body: string,
  baseDir: string,
): Promise<string> {
  let filePath = baseRel
  for (let attempt = 1; attempt <= 20; attempt++) {
    try {
      await writeFile(filePath, body, baseDir, false)
      return filePath
    } catch (err) {
      if (err instanceof FileExistsError && attempt < 20) {
        const dot = baseRel.lastIndexOf('.')
        const stem = dot > 0 ? baseRel.slice(0, dot) : baseRel
        const ext = dot > 0 ? baseRel.slice(dot) : ''
        filePath = `${stem}-${attempt + 1}${ext}`
        continue
      }
      throw err
    }
  }
  throw new Error('Could not pick unique filename after 20 attempts')
}

function redirectTo(req: NextRequest, pathRel: string): NextResponse {
  return NextResponse.redirect(appUrl(req, pathRel), 303)
}

function errorRedirect(req: NextRequest, code: string): NextResponse {
  return redirectTo(req, `/editor?shareError=${encodeURIComponent(code)}`)
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    logApi('POST', '/share-target', userEmail)
    userBaseDir = await getUserDataDir(userEmail)

    let form: FormData
    try {
      form = await request.formData()
    } catch {
      return errorRedirect(request, 'bad-form')
    }

    const files = form.getAll('files').filter((v): v is File => v instanceof File)
    const file = files[0]
    if (!file) return errorRedirect(request, 'no-file')

    const stamp = timestampStamp(new Date())

    if (file.type.startsWith('audio/')) {
      const buf = Buffer.from(await file.arrayBuffer())
      const text = await transcribeBlob(buf, file.type)
      if (!text) return errorRedirect(request, 'no-voice')
      const titleSeed = text.split(/[.\n!?]/)[0]?.trim().slice(0, 60) || 'Voice note'
      const body = buildFrontmatter() + `# ${titleSeed}\n\n${text.trim()}\n`
      const created = await writeWithSuffix(`voice/voice-${stamp}.md`, body, userBaseDir)
      invalidateCache(userEmail)
      invalidateManifestCache(userEmail)
      return redirectTo(request, `/editor/${created}`)
    }

    if (file.type.startsWith('image/')) {
      const entry = await saveMediaFile(userBaseDir, file)
      const altName = entry.name.replace(/\.[^.]+$/, '') || 'photo'
      const body =
        buildFrontmatter() +
        `# Photo note\n\n![${altName}](media://${entry.filename})\n`
      const created = await writeWithSuffix(`photos/photo-${stamp}.md`, body, userBaseDir)
      invalidateCache(userEmail)
      invalidateManifestCache(userEmail)
      return redirectTo(request, `/editor/${created}`)
    }

    return errorRedirect(request, 'unsupported-type')
  } catch (err: unknown) {
    if (err instanceof TranscribeConfigError) {
      return errorRedirect(request, 'ai-not-configured')
    }
    logError('POST', '/share-target', userEmail, err)
    void sanitizeErrorMessage(err, userBaseDir)
    return errorRedirect(request, 'server-error')
  }
}
