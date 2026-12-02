/**
 * Fencing helpers for AI prompts. The one fence is `wrapUntrusted` (lib/ai-connector/untrusted.ts); this file only adds
 * the reverse step for AI answers: an answer that echoes our fence tags must not carry them onto a screen or a record.
 */
export { UNTRUSTED_NOTICE, wrapUntrusted } from '@/lib/ai-connector/untrusted'

const FENCE_TAG = /<\s*\/?\s*untrusted_data[^>]*>/gi

/** Deep copy of a parsed AI answer with every fence tag removed from every string. */
export function stripFenceTags<T>(value: T): T {
  if (typeof value === 'string') return value.replace(FENCE_TAG, '') as T
  if (Array.isArray(value)) return value.map((v) => stripFenceTags(v)) as T
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = stripFenceTags(v)
    return out as T
  }
  return value
}
