'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

const MAX_DURATION_MS = 30 * 60_000

export type RecorderError =
  | { kind: 'unsupported' }
  | { kind: 'permission' }
  | { kind: 'unknown'; message: string }

export interface RecorderResult {
  blob: Blob
  durationMs: number
  /**
   * The loudest moment of the recording: the highest RMS level (0–1) of any
   * ~50 ms window, measured live with an AnalyserNode. `null` when the browser
   * couldn't meter the stream — then nothing is inferred from it.
   */
  peakLevel: number | null
}

/**
 * Below this peak RMS a recording is treated as silent and never sent for
 * transcription. Gemini models invent plausible sentences from silence or
 * faint mic hiss (see lib/geminiConfig.ts), so the reliable fix is not to ask.
 * Deliberately low: speech, even quiet speech, peaks well above it; it only
 * catches a muted or idle mic.
 */
export const SILENCE_PEAK_LEVEL = 0.01

/** True when a recording was metered and never rose above the silence floor. */
export function isSilentRecording(result: RecorderResult): boolean {
  return result.peakLevel !== null && result.peakLevel < SILENCE_PEAK_LEVEL
}

interface RecorderState {
  recording: boolean
  error: RecorderError | null
  start: () => Promise<void>
  /** Stops recording and resolves with the captured blob + duration (or null if nothing was captured). */
  stop: () => Promise<RecorderResult | null>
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
  const stopResolverRef = useRef<((r: RecorderResult | null) => void) | null>(null)
  const autoStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const startedAtRef = useRef<number>(0)
  const wakeLockRef = useRef<WakeLockSentinel | null>(null)
  const wakeLockReacquireRef = useRef<(() => void) | null>(null)
  const meterRef = useRef<{ ctx: AudioContext; timer: ReturnType<typeof setInterval>; peak: number } | null>(null)

  const stopMeter = useCallback((): number | null => {
    const m = meterRef.current
    if (!m) return null
    meterRef.current = null
    clearInterval(m.timer)
    m.ctx.close().catch(() => {})
    return m.peak
  }, [])

  /** Samples the stream's level every 50 ms, keeping the loudest window's RMS. Best effort. */
  const startMeter = useCallback((stream: MediaStream) => {
    try {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!Ctx) return
      const ctx = new Ctx()
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 2048
      ctx.createMediaStreamSource(stream).connect(analyser)
      const buf = new Float32Array(analyser.fftSize)
      const meter = { ctx, peak: 0, timer: setInterval(() => {
        analyser.getFloatTimeDomainData(buf)
        let sum = 0
        for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i]
        const rms = Math.sqrt(sum / buf.length)
        if (rms > meter.peak) meter.peak = rms
      }, 50) }
      meterRef.current = meter
    } catch {
      meterRef.current = null
    }
  }, [])

  const releaseStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
  }, [])

  const releaseWakeLock = useCallback(() => {
    if (wakeLockReacquireRef.current) {
      document.removeEventListener('visibilitychange', wakeLockReacquireRef.current)
      wakeLockReacquireRef.current = null
    }
    wakeLockRef.current?.release().catch(() => {})
    wakeLockRef.current = null
  }, [])

  const acquireWakeLock = useCallback(async () => {
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return
    try {
      wakeLockRef.current = await navigator.wakeLock.request('screen')
    } catch {
      // Ignore — recording continues without keep-awake
    }
  }, [])

  const cleanup = useCallback(() => {
    if (autoStopTimerRef.current) {
      clearTimeout(autoStopTimerRef.current)
      autoStopTimerRef.current = null
    }
    stopMeter()
    releaseStream()
    releaseWakeLock()
    recorderRef.current = null
    chunksRef.current = []
    stopResolverRef.current = null
    setRecording(false)
  }, [releaseStream, releaseWakeLock, stopMeter])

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
      const durationMs = startedAtRef.current ? Date.now() - startedAtRef.current : 0
      const peakLevel = stopMeter()
      const result =
        chunksRef.current.length > 0
          ? {
              blob: new Blob(chunksRef.current, { type: mimeType ?? 'audio/webm' }),
              durationMs,
              peakLevel,
            }
          : null
      const resolver = stopResolverRef.current
      cleanup()
      resolver?.(result)
    }

    recorderRef.current = recorder
    startMeter(stream)
    recorder.start()
    startedAtRef.current = Date.now()
    setRecording(true)

    void acquireWakeLock()
    // Wake lock auto-releases when tab hides; reacquire on return.
    const reacquire = () => {
      if (document.visibilityState === 'visible' && recorderRef.current?.state === 'recording') {
        void acquireWakeLock()
      }
    }
    wakeLockReacquireRef.current = reacquire
    document.addEventListener('visibilitychange', reacquire)

    autoStopTimerRef.current = setTimeout(() => {
      if (recorderRef.current?.state === 'recording') {
        recorderRef.current.stop()
      }
    }, MAX_DURATION_MS)
  }, [recording, cleanup, releaseStream, acquireWakeLock, startMeter, stopMeter])

  const stop = useCallback(() => {
    return new Promise<RecorderResult | null>((resolve) => {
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
