import { GoogleGenAI, ThinkingLevel } from '@google/genai'

/**
 * Model for text transform and image transcription. Override with
 * `GEMINI_MODEL`. `gemini-3.8-flash` is Google's current stable Flash model
 * (https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash).
 */
export const GEMINI_MODEL = process.env.GEMINI_MODEL?.trim() || 'gemini-3.8-flash'

/**
 * Model for voice-note transcription. Override with `GEMINI_VOICE_MODEL`.
 *
 * Chosen for how it handles **silence**, not speech: every model transcribes
 * speech correctly, but most invent plausible sentences from a silent or
 * hissing recording, even when told to answer NO_SPEECH — and a fabricated
 * transcript inserted into a note is worse than a missing one. Measured
 * 2026-12-08 (4 s of digital silence / faint hiss, NO_SPEECH prompt):
 *
 * - `gemini-2.5-flash` (the previous default) has been routed by Google to
 *   `gemini-3.5-flash-lite` since 2026-12-01, which invented text from silence
 *   ("You need to check your browser extension.", "00:00").
 * - `gemini-3.6-flash`, `gemini-3.8-flash`, `gemini-4-carbon`: invented text
 *   from silence in most runs.
 * - `gemini-4-hydrogen`: 1 invented sentence in 15 silence runs, 0 in 15 hiss
 *   runs; `gemini-4-neon`: 0 of 12, at twice the price and slower.
 *
 * No model is reliable on its own, so the recorder also meters the input and
 * never sends a silent recording (`hooks/useVoiceRecorder.ts`,
 * `isSilentRecording`). Re-run that silence check before changing this.
 */
export const GEMINI_VOICE_MODEL = process.env.GEMINI_VOICE_MODEL?.trim() || 'gemini-4-hydrogen'

const isGemini3Plus = (model: string) => /^gemini-([3-9]|\d{2,})/.test(model)

/**
 * Gemini 3 and 4 models think dynamically by default, which spends output tokens
 * and seconds on tasks that need none (transcription is copying, not reasoning).
 * 2.x models reject `thinkingLevel`, so it is only sent to Gemini 3+. LOW, not
 * MINIMAL: `gemini-3.8-flash` answers 400 "Thinking level MINIMAL is not supported".
 */
export function thinkingConfig(model: string): { thinkingConfig?: { thinkingLevel: ThinkingLevel } } {
  return isGemini3Plus(model) ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}
}

/**
 * Gemini 3+ is tuned for its default temperature of 1.0, and Google now lists
 * `temperature`/`top_p`/`top_k` as deprecated for it; older models keep the deterministic setting the
 * prompts were written for.
 */
export function temperatureFor(model: string, preferred: number): { temperature?: number } {
  return isGemini3Plus(model) ? {} : { temperature: preferred }
}

/**
 * One place to build the client. `v1beta` is pinned because the `v1` default
 * of SDK 3.x rejects `systemInstruction` for 2.5 models ("Developer
 * instruction is not enabled for api version v1").
 */
export function createGeminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({ apiKey, httpOptions: { apiVersion: 'v1beta' } })
}
