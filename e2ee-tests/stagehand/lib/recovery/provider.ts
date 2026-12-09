/**
 * Thin provider interface for the recovery classifier/planner, so the loop and
 * its tests never depend on a vendor. Default implementation: Gemini via
 * @google/genai, following lib/geminiConfig.ts conventions (apiVersion 'v1beta',
 * thinkingLevel LOW for Gemini 3+, default temperature for 3+).
 */
import type { Evidence, FailureCategory, RecoveryStrategy } from './types.ts'

export interface RecoveryVerdict {
  category: FailureCategory
  strategy: RecoveryStrategy
  reasoning?: string
  /** Only for rephrase-retry: a reworded instruction for the SAME goal. */
  rephrased?: string
}

export interface RecoveryProvider {
  readonly name: string
  /** Classify a failure and pick a strategy. Return null when unsure. Output is validated by the loop. */
  classify(input: { evidence: Evidence; instruction?: string; allowedCategories: FailureCategory[]; allowedStrategies: RecoveryStrategy[] }): Promise<RecoveryVerdict | null>
}

/** Compact, secret-free text view of the evidence for a prompt. Pure. */
export function evidenceDigest(ev: Evidence, maxBody = 2500): string {
  const lines = [
    `step: ${ev.stepName}`,
    `error: ${ev.error.name}: ${ev.error.message.slice(0, 400)}`,
    `url: ${ev.url}`,
    ev.probe ? `dom probe: ${JSON.stringify(ev.probe)}` : 'dom probe: unavailable',
    `console errors: ${JSON.stringify(ev.consoleErrors.slice(0, 5))}`,
    `page errors: ${JSON.stringify(ev.pageErrors.slice(0, 3))}`,
    `failed requests: ${JSON.stringify(ev.network.slice(0, 5))}`,
    `native dialogs: ${JSON.stringify(ev.dialogs.slice(0, 3))}`,
    `visible text: ${ev.bodyText.slice(0, maxBody)}`,
  ]
  return redact(lines.join('\n'))
}

/** Strip anything that looks like a credential before it goes into a prompt or an artifact. */
export function redact(text: string, extra: string[] = []): string {
  let out = text.replace(/tnk_[A-Za-z0-9_-]{20,}/g, 'tnk_[redacted]').replace(/AIza[0-9A-Za-z_-]{20,}/g, '[redacted-key]')
  for (const s of [process.env.GEMINI_API_KEY, ...extra]) if (s && s.length > 8) out = out.split(s).join('[redacted]')
  return out
}

export function buildPrompt(input: { evidence: Evidence; instruction?: string; allowedCategories: FailureCategory[]; allowedStrategies: RecoveryStrategy[] }): string {
  return [
    'You triage a failed step of an automated browser test for a notes web app.',
    'You may ONLY classify the failure and choose a recovery strategy about navigation/interaction (dismiss overlays, unlock, reload, wait, re-observe, reword).',
    'You must NOT suggest changing data or clicking destructive controls. If the app itself looks broken (server error, stack trace, wrong data), answer category "app-bug" and strategy "abort".',
    `Allowed categories: ${input.allowedCategories.join(', ')}`,
    `Allowed strategies: ${input.allowedStrategies.join(', ')}`,
    input.instruction ? `The step was trying to: ${input.instruction}` : '',
    'Evidence:',
    evidenceDigest(input.evidence),
  ].filter(Boolean).join('\n')
}

/** Parse + validate a model reply. Pure; tolerates code fences. Returns null for anything not in the closed sets. */
export function parseVerdict(raw: string, categories: readonly string[], strategies: readonly string[]): RecoveryVerdict | null {
  let text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim()
  let obj: any
  try {
    obj = JSON.parse(text)
  } catch {
    return null
  }
  if (!obj || typeof obj !== 'object') return null
  if (!categories.includes(obj.category) || !strategies.includes(obj.strategy)) return null
  return {
    category: obj.category,
    strategy: obj.strategy,
    reasoning: typeof obj.reasoning === 'string' ? obj.reasoning.slice(0, 300) : undefined,
    rephrased: typeof obj.rephrased === 'string' ? obj.rephrased.slice(0, 400) : undefined,
  }
}

const GEMINI3_PLUS = /^gemini-([3-9]|\d{2,})/

/** Gemini implementation. @google/genai is imported lazily so unit tests never load it. */
export class GeminiRecoveryProvider implements RecoveryProvider {
  readonly name: string
  constructor(private apiKey: string, private model: string) {
    this.name = `gemini:${model}`
  }

  async classify(input: Parameters<RecoveryProvider['classify']>[0]): Promise<RecoveryVerdict | null> {
    const { GoogleGenAI, ThinkingLevel, Type } = await import('@google/genai')
    const ai = new GoogleGenAI({ apiKey: this.apiKey, httpOptions: { apiVersion: 'v1beta' } })
    const res = await ai.models.generateContent({
      model: this.model,
      contents: buildPrompt(input),
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            category: { type: Type.STRING, enum: input.allowedCategories },
            strategy: { type: Type.STRING, enum: input.allowedStrategies },
            reasoning: { type: Type.STRING },
            rephrased: { type: Type.STRING },
          },
          required: ['category', 'strategy'],
        },
        // LOW, not MINIMAL (rejected with 400); temperature left at default for Gemini 3+ (deprecated there).
        ...(GEMINI3_PLUS.test(this.model) ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : { temperature: 0 }),
      },
    })
    return parseVerdict(res.text ?? '', input.allowedCategories, input.allowedStrategies)
  }
}

export function defaultProvider(apiKey: string, model: string): RecoveryProvider | undefined {
  return apiKey ? new GeminiRecoveryProvider(apiKey, model) : undefined
}
