/**
 * Model prices and spend limits for the AI door. Prices are list prices per 1,000,000 tokens, in micro-dollars
 * (1 USD = 1,000,000). Models are pinned per task in lib/ai/tasks.ts; there is no model picker anywhere.
 */
export type AiModel = 'gpt-4o' | 'gpt-4o-mini'

export const MODEL_PRICES: Record<AiModel, { inputPerMillion: number; outputPerMillion: number }> = {
  'gpt-4o': { inputPerMillion: 2_500_000, outputPerMillion: 10_000_000 },
  'gpt-4o-mini': { inputPerMillion: 150_000, outputPerMillion: 600_000 },
}

/** Cost in micro-dollars, rounded up (never under-counts). */
export function costMicroUsd(model: AiModel, inputTokens: number, outputTokens: number): number {
  const p = MODEL_PRICES[model]
  const i = Math.max(0, Math.ceil(inputTokens))
  const o = Math.max(0, Math.ceil(outputTokens))
  return Math.ceil((i * p.inputPerMillion + o * p.outputPerMillion) / 1_000_000)
}

/**
 * Worst-case input tokens for a prompt: 1 token per 3 characters (real text is ~4, so this over-reserves) plus a fixed
 * allowance per image. Only used to RESERVE spend before a run; the run is billed on the tokens the provider reports.
 */
export function estimateInputTokens(chars: number, imageTokens = 0): number {
  return Math.ceil(Math.max(0, chars) / 3) + Math.max(0, imageTokens)
}

/** Default hard monthly limit per company (USD). Platform env AI_MONTHLY_CAP_USD overrides it for every company. */
export const DEFAULT_MONTHLY_CAP_USD = 50
/** A demo company gets a small limit of its own (it is shown to prospects, never billed to a customer). */
export const DEMO_MONTHLY_CAP_USD = 2

export function monthlyCapMicroUsd(isDemo: boolean): number {
  if (isDemo) return DEMO_MONTHLY_CAP_USD * 1_000_000
  const raw = Number(process.env.AI_MONTHLY_CAP_USD)
  const usd = Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_MONTHLY_CAP_USD
  return Math.round(usd * 1_000_000)
}
