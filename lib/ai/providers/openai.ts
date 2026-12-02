/**
 * The ONLY place in the app (besides the roof-measure route, which stays outside the door) that calls OpenAI.
 * Plain fetch to the Chat Completions API with the server's OPENAI_API_KEY. No SDK: one request shape for both
 * the one-shot and the streaming call, and usage (tokens) read from both.
 */
import { AiProviderError, type AiCallRequest, type AiCallResult, type AiMessage, type AiProvider, type AiStream, type AiUsage } from '@/lib/ai/providers/types'

const OPENAI_CHAT_URL = 'https://api.openai.com/v1/chat/completions'

function key(): string {
  return process.env.OPENAI_API_KEY || ''
}

function toOpenAiMessage(m: AiMessage): Record<string, unknown> {
  if (typeof m.content === 'string') return { role: m.role, content: m.content }
  return {
    role: m.role,
    content: m.content.map((p) => (p.type === 'text' ? { type: 'text', text: p.text } : { type: 'image_url', image_url: { url: p.dataUrl, detail: p.detail } })),
  }
}

function body(req: AiCallRequest, stream: boolean): string {
  return JSON.stringify({
    model: req.model,
    messages: req.messages.map(toOpenAiMessage),
    max_tokens: req.maxOutputTokens,
    ...(req.temperature === undefined ? {} : { temperature: req.temperature }),
    ...(req.json ? { response_format: { type: 'json_object' } } : {}),
    ...(stream ? { stream: true, stream_options: { include_usage: true } } : {}),
  })
}

function usageOf(u: unknown): AiUsage | null {
  const o = u as { prompt_tokens?: unknown; completion_tokens?: unknown } | null | undefined
  if (!o || typeof o.prompt_tokens !== 'number' || typeof o.completion_tokens !== 'number') return null
  return { inputTokens: o.prompt_tokens, outputTokens: o.completion_tokens }
}

async function post(req: AiCallRequest, stream: boolean): Promise<Response> {
  const apiKey = key()
  if (!apiKey) throw new AiProviderError('OpenAI is not configured on this server', 'not_configured')
  let res: Response
  try {
    res = await fetch(OPENAI_CHAT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: body(req, stream),
      signal: req.signal,
    })
  } catch (e) {
    if (req.signal?.aborted) throw new AiProviderError('OpenAI did not answer in time', 'timeout')
    throw new AiProviderError(`OpenAI request failed: ${e instanceof Error ? e.message : String(e)}`, 'network')
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    console.error('[ai] OpenAI error', res.status, text.slice(0, 500))
    throw new AiProviderError(`OpenAI error (${res.status})`, 'http', res.status)
  }
  return res
}

export const openAiProvider: AiProvider = {
  name: 'openai',
  configured: () => Boolean(key()),

  async complete(req: AiCallRequest): Promise<AiCallResult> {
    const res = await post(req, false)
    let json: { choices?: Array<{ message?: { content?: string | null } }>; usage?: unknown }
    try {
      json = await res.json()
    } catch {
      if (req.signal?.aborted) throw new AiProviderError('OpenAI did not answer in time', 'timeout')
      throw new AiProviderError('OpenAI sent an unreadable answer', 'network')
    }
    return { text: json.choices?.[0]?.message?.content ?? '', usage: usageOf(json.usage) }
  },

  async stream(req: AiCallRequest): Promise<AiStream> {
    const res = await post(req, true)
    let usage: AiUsage | null = null
    const bodyStream = res.body
    async function* chunks(): AsyncGenerator<string> {
      if (!bodyStream) return
      const reader = bodyStream.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let finished = false
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) {
            finished = true
            break
          }
          buffer += decoder.decode(value, { stream: true })
          const lines = buffer.split('\n')
          buffer = lines.pop() ?? ''
          for (const line of lines) {
            const trimmed = line.trim()
            if (!trimmed.startsWith('data: ')) continue
            const payload = trimmed.slice(6)
            if (payload === '[DONE]') continue
            try {
              const parsed = JSON.parse(payload) as { choices?: Array<{ delta?: { content?: string } }>; usage?: unknown }
              const u = usageOf(parsed.usage)
              if (u) usage = u
              const token = parsed.choices?.[0]?.delta?.content
              if (typeof token === 'string' && token.length > 0) yield token
            } catch {
              // Ignore malformed chunks.
            }
          }
        }
      } finally {
        // Stopped early (person left, timeout, consumer returned): close the connection to OpenAI, not just our side.
        if (!finished) await reader.cancel().catch(() => undefined)
        reader.releaseLock()
      }
    }
    return { chunks: chunks(), usage: () => usage }
  },
}
