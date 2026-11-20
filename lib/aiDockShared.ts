import type { RecorderError } from '@/hooks/useVoiceRecorder'
import { encryptNote, isUnlocked } from '@/lib/crypto/keyring'
import type {
  TranscribeResponse,
  TranscribeImageResponse,
  AiTransformResponse,
  CreateFileResponse,
} from '@/types/api'

export type Phase =
  | { kind: 'idle' }
  | { kind: 'loading'; label?: string }
  | { kind: 'review'; result: string; promptLabel: string }
  | { kind: 'error'; message: string }

export const LARGE_RECORDING_MS = 5 * 60_000
export const MIN_RECORDING_MS = 800

export function recorderErrorMessage(err: RecorderError): string {
  switch (err.kind) {
    case 'unsupported':
      return 'Voice recording is not supported in this browser.'
    case 'permission':
      return 'Microphone permission was denied.'
    case 'unknown':
      return err.message || 'Microphone error'
  }
}

export function confirmLargeRecording(durationMs: number): boolean {
  if (durationMs <= LARGE_RECORDING_MS) return true
  const minutes = Math.round(durationMs / 60_000)
  return window.confirm(
    `This recording is ${minutes} minutes long. Send it for transcription?`,
  )
}

export async function transcribeAudio(blob: Blob): Promise<string> {
  const form = new FormData()
  form.append('audio', blob, 'recording.webm')
  const res = await fetch('/api/ai/transcribe', { method: 'POST', body: form })
  const data = (await res.json()) as TranscribeResponse | { error: string }
  if (!res.ok) {
    throw new Error('error' in data ? data.error : `HTTP ${res.status}`)
  }
  return (data as TranscribeResponse).text
}

/** Requests a Gemini transcription/description for an already-uploaded image. Returns null on failure. */
export async function transcribeImage(filename: string): Promise<string | null> {
  try {
    const res = await fetch('/api/ai/transcribe-image', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename }),
    })
    const data = (await res.json()) as TranscribeImageResponse | { error: string }
    if (!res.ok) return null
    return (data as TranscribeImageResponse).text
  } catch {
    return null
  }
}

export async function transformContent(content: string, prompt: string): Promise<string> {
  const res = await fetch('/api/ai/transform', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content, prompt }),
  })
  const data = (await res.json()) as AiTransformResponse | { error: string }
  if (!res.ok) throw new Error('error' in data ? data.error : `HTTP ${res.status}`)
  return (data as AiTransformResponse).result
}

export async function createFileWithRetry(
  basePath: string,
  content: string,
): Promise<CreateFileResponse> {
  let filePath = basePath
  let attempt = 1
  while (true) {
    // Encrypted per attempt, not once outside the loop: a collision retry
    // picks a genuinely different path, which must get its own fresh
    // envelope id (lib/crypto/recordIds.ts is keyed by path) rather than
    // reusing the id minted for the path that turned out to be taken.
    const body = isUnlocked() ? await encryptNote(content, filePath) : content
    const res = await fetch('/api/files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: filePath, content: body, placeAtTop: true }),
    })
    const data = await res.json()
    if (res.ok) {
      // The server never rewrites an envelope (see offlineCreateFile's
      // comment in lib/offlineMutations.ts for the full reasoning) — for an
      // encrypted vault, return the plaintext we already have rather than
      // the ciphertext the server echoed back.
      return { ...(data as CreateFileResponse), content: isUnlocked() ? content : data.content }
    }
    if (attempt < 20 && typeof data.error === 'string' && data.error.includes('already exists')) {
      const dot = basePath.lastIndexOf('.')
      const stem = dot > 0 ? basePath.slice(0, dot) : basePath
      const ext = dot > 0 ? basePath.slice(dot) : ''
      attempt++
      filePath = `${stem}-${attempt}${ext}`
      continue
    }
    throw new Error(typeof data.error === 'string' ? data.error : `HTTP ${res.status}`)
  }
}

// ---- Folder summarization ------------------------------------------------

export interface FolderSummaryFile {
  path: string
  content: string
  /** Unix timestamp (seconds) of last modification, used for date↔action context. */
  mtime?: number
}

export const FOLDER_SUMMARY_FILE_CAP = 40
const FOLDER_PER_FILE_CHAR_CAP = 4000
const FOLDER_TOTAL_CHAR_CAP = 45_000

/** Filename prefix used for generated folder summaries; excluded from future runs. */
export const FOLDER_SUMMARY_PREFIX = '_summary-'

export const FOLDER_SUMMARY_PROMPT =
  'Read the following notes from a single folder and produce a consolidated briefing. ' +
  'Each note is labelled with its file path and a "Last modified" date.\n\n' +
  'Produce exactly these two sections, in this order:\n\n' +
  '## Summary\n' +
  '- Synthesize the key points across all notes, grouped by theme using markdown headings ' +
  '(###) and bullet lists. Deduplicate overlapping points.\n\n' +
  '## Actionable Tasks\n' +
  '- Extract concrete, actionable to-dos implied by the notes as a markdown checklist using "- [ ]".\n' +
  '- When a task relates to a dated note or an explicit deadline in the text, prefix it with the ' +
  'relevant date as (YYYY-MM-DD).\n' +
  '- Order tasks from most urgent / most recent to least.\n' +
  '- If there are genuinely no action items, write "- [ ] (no outstanding tasks)".\n\n' +
  'Start directly with the "## Summary" heading — no preamble, intro, or closing remarks.'

/** Concatenates folder files into a single capped payload with per-file date headers. */
export function buildFolderSummaryInput(files: FolderSummaryFile[]): string {
  const sections: string[] = []
  let total = 0
  for (const f of files) {
    let body = f.content
    if (body.length > FOLDER_PER_FILE_CHAR_CAP) {
      body = body.slice(0, FOLDER_PER_FILE_CHAR_CAP) + '\n\n…[truncated]'
    }
    const date =
      typeof f.mtime === 'number'
        ? new Date(f.mtime * 1000).toISOString().slice(0, 10)
        : 'unknown date'
    const block = `## File: ${f.path}\nLast modified: ${date}\n\n${body}\n`
    if (total + block.length > FOLDER_TOTAL_CHAR_CAP) break
    sections.push(block)
    total += block.length
  }
  return sections.join('\n---\n\n')
}

/** Prompt used when revising an existing folder summary rather than creating one. */
export const FOLDER_SUMMARY_UPDATE_PROMPT =
  'You are updating an existing consolidated briefing for a single folder of notes. ' +
  'Below is the EXISTING SUMMARY, followed by the CURRENT NOTES — each note labelled ' +
  'with its file path and a "Last modified" date.\n\n' +
  'Produce a refreshed briefing in exactly these two sections, in this order:\n\n' +
  '## Summary\n' +
  '- Revise the existing summary using the current notes: fold in new or changed ' +
  'information, keep still-relevant points, and drop anything no longer applicable. ' +
  'Group by theme using markdown headings (###) and bullet lists. Deduplicate.\n\n' +
  '## Actionable Tasks\n' +
  '- Re-evaluate the to-dos as a markdown checklist using "- [ ]". Carry forward open ' +
  'items that still apply, add new ones implied by the notes, and drop completed or ' +
  'obsolete ones.\n' +
  '- When a task relates to a dated note or an explicit deadline in the text, prefix it ' +
  'with the relevant date as (YYYY-MM-DD).\n' +
  '- Order tasks from most urgent / most recent to least.\n' +
  '- If there are genuinely no action items, write "- [ ] (no outstanding tasks)".\n\n' +
  'Start directly with the "## Summary" heading — no preamble, intro, or closing remarks.'

/** Builds the update payload: the prior summary body followed by the current notes. */
export function buildFolderSummaryUpdateInput(
  files: FolderSummaryFile[],
  priorSummaryBody: string,
): string {
  return (
    'EXISTING SUMMARY (revise this):\n\n' +
    priorSummaryBody.trim() +
    '\n\n=== CURRENT NOTES IN FOLDER ===\n\n' +
    buildFolderSummaryInput(files)
  )
}

const FRONTMATTER_RE = /^---\s*\n([\s\S]*?)\n---\s*\n?/

/** Removes a leading YAML frontmatter block, returning just the markdown body. */
export function stripFrontmatter(md: string): string {
  return md.replace(FRONTMATTER_RE, '')
}

/** Reads a single scalar field from a leading YAML frontmatter block. */
export function readFrontmatterField(md: string, key: string): string | undefined {
  const m = FRONTMATTER_RE.exec(md)
  if (!m) return undefined
  const line = m[1].split('\n').find((l) => l.startsWith(`${key}:`))
  if (!line) return undefined
  const value = line.slice(key.length + 1).trim()
  const quoted = value.match(/^(['"])(.*)\1$/)
  return quoted ? quoted[2] : value
}

/** Builds the frontmatter + title header for a generated folder summary file. */
export function buildSummaryFrontmatter(opts: {
  folder: string
  name: string
  created: string
  updated: string
  files: number
}): string {
  return (
    `---\nsource: ai-folder-summary\nfolder: ${opts.folder}\n` +
    `created: '${opts.created}'\nupdated: '${opts.updated}'\nfiles: ${opts.files}\n---\n\n` +
    `# Summary — ${opts.name}\n\n`
  )
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

export function timestampStamp(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`
}

export function dateStamp(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}
