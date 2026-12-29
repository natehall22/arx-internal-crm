/**
 * Reports -> Forecast: the open deals, by where they stand. PURE keys, words and links (safe for client components). The rules and
 * loaders live in lib/forecast-rows.ts.
 */
export type ForecastPeriod = 'month' | 'quarter' | 'year'
export const FORECAST_PERIODS: readonly ForecastPeriod[] = ['month', 'quarter', 'year']

/** Worked on lately: these can still close. */
export const LIVE_ROW_KEYS = ['booked', 'inspected', 'quoted', 'early'] as const
/** Nothing has happened on them in QUIET_DAYS: never counted, listed to be worked or closed out. */
export const QUIET_ROW_KEYS = ['quiet_claim', 'quiet_inspected', 'quiet_quoted', 'quiet_early'] as const
/** They said no (or there was nothing to fix) and the deal is still open: to be closed out, however lately it was touched. */
export const SAID_NO_KEY = 'said_no'
/** Every quiet deal together. */
export const QUIET_ALL_KEY = 'quiet'
export type LiveRowKey = (typeof LIVE_ROW_KEYS)[number]
export type QuietRowKey = (typeof QUIET_ROW_KEYS)[number]
export type ForecastRowKey = LiveRowKey | QuietRowKey | typeof SAID_NO_KEY | typeof QUIET_ALL_KEY

export const QUIET_DAYS = 60

const ROW_LABEL: Record<ForecastRowKey, string> = {
  booked: 'Appointment booked',
  inspected: 'Inspected, not signed yet',
  quoted: 'Quote out, no answer yet',
  early: 'New, not quoted or inspected yet',
  quiet: 'Gone quiet',
  quiet_claim: 'Gone quiet: insurance agreement signed', // roofing-ok: only deals with a claim stage land here
  quiet_inspected: 'Gone quiet: inspected, never signed',
  quiet_quoted: 'Gone quiet: quote never answered',
  quiet_early: 'Gone quiet: never quoted or inspected',
  said_no: 'Said no, still marked open',
}

export function isForecastRowKey(v: unknown): v is ForecastRowKey {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(ROW_LABEL, v)
}

/** The words on the row and on the list's chip. */
export const forecastRowLabel = (key: ForecastRowKey): string => ROW_LABEL[key]

/** Every row opens the Opportunities list on exactly the deals it counted. */
export const forecastRowHref = (key: ForecastRowKey): string => `/opportunities?forecast=${key}`
