/**
 * What an AI provider must do for the door (lib/ai/door.ts). Adding a provider later = one file in this folder that
 * implements `AiProvider` + one line in `providers/index.ts`. Nothing outside lib/ai/providers/ talks to a provider's API
 * (gate: lib/__tests__/ai-door-gate.test.ts).
 */
export type AiProviderName = 'openai'

export type AiContentPart = { type: 'text'; text: string } | { type: 'image'; dataUrl: string; detail: 'low' | 'high' | 'auto' }

export type AiMessage = { role: 'system' | 'user' | 'assistant'; content: string | AiContentPart[] }

export type AiCallRequest = {
  model: string
  messages: AiMessage[]
  maxOutputTokens: number
  temperature?: number
  /** Ask the model for a JSON object (OpenAI json mode). */
  json?: boolean
  signal?: AbortSignal
}

export type AiUsage = { inputTokens: number; outputTokens: number }

export type AiCallResult = { text: string; usage: AiUsage | null }

/** A stream that already got an OK answer from the provider. `usage` resolves after the last chunk (null if not sent). */
export type AiStream = { chunks: AsyncIterable<string>; usage: () => AiUsage | null }

export class AiProviderError extends Error {
  constructor(
    message: string,
    readonly kind: 'not_configured' | 'http' | 'timeout' | 'network',
    readonly status?: number
  ) {
    super(message)
    this.name = 'AiProviderError'
  }
}

export interface AiProvider {
  readonly name: AiProviderName
  /** True when the server has what it needs to call this provider (its key). */
  configured(): boolean
  complete(req: AiCallRequest): Promise<AiCallResult>
  stream(req: AiCallRequest): Promise<AiStream>
}
