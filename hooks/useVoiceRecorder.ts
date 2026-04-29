'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

const MAX_DURATION_MS = 60_000

export type RecorderError =
  | { kind: 'unsupported' }
  | { kind: 'permission' }
  | { kind: 'unknown'; message: string }

interface RecorderState {
  recording: boolean
  error: RecorderError | null
  start: () => Promise<void>
  /** Stops recording and resolves with the captured Blob (or null if nothing was captured). */
  stop: () => Promise<Blob | null>
  cancel: () => void
}

function pickMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4',
  ]
  for (const t of candidates) {
    if (MediaRecorder.isTypeSupported(t)) return t
  }
  return undefined
}

export function useVoiceRecorder(): RecorderState {
  const [recording, setRecording] = useState(false)
  const [error, setError] = useState<RecorderError | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const stopResolverRef = useRef<((b: Blob | null) => void) | null>(null)
  const autoStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const releaseStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
  }, [])

  const cleanup = useCallback(() => {
    if (autoStopTimerRef.current) {
      clearTimeout(autoStopTimerRef.current)
      autoStopTimerRef.current = null
    }
    releaseStream()
    recorderRef.current = null
    chunksRef.current = []
    stopResolverRef.current = null
    setRecording(false)
  }, [releaseStream])

  const start = useCallback(async () => {
    setError(null)
    if (recording) return

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setError({ kind: 'unsupported' })
      return
    }

    const mimeType = pickMimeType()

    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (err) {
      const name = err instanceof Error ? err.name : ''
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        setError({ kind: 'permission' })
      } else {
        setError({
          kind: 'unknown',
          message: err instanceof Error ? err.message : 'mic error',
        })
      }
      return
    }

    streamRef.current = stream
    chunksRef.current = []

    let recorder: MediaRecorder
    try {
      recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
    } catch (err) {
      releaseStream()
      setError({
        kind: 'unknown',
        message: err instanceof Error ? err.message : 'recorder init failed',
      })
      return
    }

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunksRef.current.push(e.data)
    }
    recorder.onstop = () => {
      const blob =
        chunksRef.current.length > 0
          ? new Blob(chunksRef.current, { type: mimeType ?? 'audio/webm' })
          : null
      const resolver = stopResolverRef.current
      cleanup()
      resolver?.(blob)
    }

    recorderRef.current = recorder
    recorder.start()
    setRecording(true)

    autoStopTimerRef.current = setTimeout(() => {
      if (recorderRef.current?.state === 'recording') {
        recorderRef.current.stop()
      }
    }, MAX_DURATION_MS)
  }, [recording, cleanup, releaseStream])

  const stop = useCallback(() => {
    return new Promise<Blob | null>((resolve) => {
      const rec = recorderRef.current
      if (!rec || rec.state === 'inactive') {
        resolve(null)
        return
      }
      stopResolverRef.current = resolve
      rec.stop()
    })
  }, [])

  const cancel = useCallback(() => {
    const rec = recorderRef.current
    if (rec && rec.state !== 'inactive') {
      stopResolverRef.current = null
      rec.onstop = null
      rec.stop()
    }
    cleanup()
  }, [cleanup])

  useEffect(() => {
    return () => {
      cancel()
    }
  }, [cancel])

  return { recording, error, start, stop, cancel }
}
