import type { RecorderError } from '@/hooks/useVoiceRecorder'
import type {
  TranscribeResponse,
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
    const res = await fetch('/api/files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: filePath, content }),
    })
    const data = await res.json()
    if (res.ok) return data as CreateFileResponse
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

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

export function timestampStamp(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`
}

export function dateStamp(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}
