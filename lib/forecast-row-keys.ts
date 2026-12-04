/**
 * Reports -> Forecast row keys, labels and links: PURE (safe for client components). The rules and loaders live in lib/forecast-rows.ts.
 */
export type ForecastPeriod = 'month' | 'quarter' | 'year'
export const FORECAST_PERIODS: readonly ForecastPeriod[] = ['month', 'quarter', 'year']
export const COMMERCIAL_CATEGORY = 'commercial'

export const INSURANCE_STAGE_LABELS: Record<string, string> = {
  contingency_signed: 'Contingency signed',
  claim_filed: 'Claim filed', // roofing-ok: insurance-gated
  claim_approved: 'Claim approved', // roofing-ok: insurance-gated
  acv_received: 'ACV received',
  job_complete: 'Job complete',
  depreciation_filed: 'Depreciation filed',
  depreciation_received: 'Depreciation received',
  supplements_filed: 'Supplements filed',
  fully_collected: 'Fully collected',
}
export const insuranceStageLabel = (stage: string) => INSURANCE_STAGE_LABELS[stage] || stage

// ── Row keys ───────────────────────────────────────────────────────────────────────────────────────────────────────
export const INSURANCE_ROW_PREFIX = 'ins_'
export const INSURANCE_ALL_KEY = 'insurance'
export const RETAIL_ROW_KEYS = ['retail_signed', 'retail_contract_sent', 'retail_ran_pending', 'retail_scheduled'] as const
export const COMMERCIAL_ROW_KEYS = ['commercial_signed', 'commercial_contract_sent', 'commercial_ran_pending', 'commercial_scheduled'] as const
export type ForecastBucket = 'retail' | 'commercial'
export type DealStep = 'signed' | 'contract_sent' | 'ran_pending' | 'scheduled'
export const DEAL_STEPS: readonly DealStep[] = ['signed', 'contract_sent', 'ran_pending', 'scheduled']
export const DEAL_STEP_LABEL: Record<DealStep, string> = {
  signed: 'Signed / active jobs',
  contract_sent: 'Contract sent',
  ran_pending: 'Inspection ran, pending',
  scheduled: 'Inspection scheduled',
}
export const dealRowKey = (bucket: ForecastBucket, step: DealStep) => `${bucket}_${step}`
export const insuranceRowKey = (stage: string) => `${INSURANCE_ROW_PREFIX}${stage}`

export function isForecastRowKey(v: unknown): v is string {
  if (typeof v !== 'string') return false
  if (v === INSURANCE_ALL_KEY) return true
  if ((RETAIL_ROW_KEYS as readonly string[]).includes(v) || (COMMERCIAL_ROW_KEYS as readonly string[]).includes(v)) return true
  return v.startsWith(INSURANCE_ROW_PREFIX) && /^[a-z_]{1,40}$/.test(v.slice(INSURANCE_ROW_PREFIX.length))
}
/** A row made of production jobs (the job board lists it); every other row is deals (the Opportunities list). */
export const isJobRowKey = (key: string) => key === 'retail_signed' || key === 'commercial_signed'

/** The words on the list's chip. */
export function forecastRowLabel(key: string): string {
  if (key === INSURANCE_ALL_KEY) return 'Insurance pipeline' // roofing-ok: insurance-gated
  if (key.startsWith(INSURANCE_ROW_PREFIX)) return `Insurance: ${insuranceStageLabel(key.slice(INSURANCE_ROW_PREFIX.length))}`
  const bucket = key.startsWith('commercial_') ? 'Commercial' : 'Retail'
  const step = DEAL_STEPS.find((s) => key.endsWith(`_${s}`))
  return step ? `${bucket}: ${DEAL_STEP_LABEL[step]}` : key
}


/** Where a row opens: signed rows = the job board; every other row (and the whole insurance pipeline) = the Opportunities list. */
export function forecastRowHref(key: string, period: ForecastPeriod): string {
  const q = `forecast=${encodeURIComponent(key)}&period=${period}`
  return isJobRowKey(key) ? `/ops?${q}` : `/opportunities?${q}`
}
