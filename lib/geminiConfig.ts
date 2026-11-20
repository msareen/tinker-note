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
 * Deliberately NOT the same as {@link GEMINI_MODEL}: in testing, every Gemini
 * 3.x Flash model (3.5-flash, 3.8-flash) invented plausible sentences from
 * silence or faint mic hiss — even when told to answer NO_SPEECH — and
 * 3.5-flash-lite answered "00:00". `gemini-2.5-flash` returned nothing for the
 * same inputs, which the caller maps to "no voice detected". A fabricated
 * transcript inserted into a note is worse than a missing one.
 *
 * Google lists 2.5 as still served with no firm shutdown date; if it is
 * retired, set `GEMINI_VOICE_MODEL` to a newer model and re-check silence.
 */
export const GEMINI_VOICE_MODEL = process.env.GEMINI_VOICE_MODEL?.trim() || 'gemini-2.5-flash'

const isGemini3Plus = (model: string) => /^gemini-([3-9]|\d{2,})/.test(model)

/**
 * Gemini 3 models think dynamically by default, which spends output tokens and
 * seconds on tasks that need none (transcription is copying, not reasoning).
 * 2.x models reject `thinkingLevel`, so it is only sent to Gemini 3+. LOW, not
 * MINIMAL: `gemini-3.8-flash` answers 400 "Thinking level MINIMAL is not supported".
 */
export function thinkingConfig(model: string): { thinkingConfig?: { thinkingLevel: ThinkingLevel } } {
  return isGemini3Plus(model) ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}
}

/**
 * Gemini 3 is tuned for its default temperature of 1.0 and Google advises
 * against lowering it; older models keep the deterministic setting the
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
