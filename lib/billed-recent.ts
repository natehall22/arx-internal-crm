import type { SupabaseClient } from '@supabase/supabase-js'

import { buildReportContext, runReport } from '@/lib/reporting/run'

/**
 * "Billed, last 7 days": the Revenue report's billed total over the rolling 7 days (the ONE definition of billed, rpt_revenue). Today's
 * service tile and the Money page's tile both read it here. Callers check `reports:financials` first; null = it could not be read
 * (shown as a dash, never a false 0).
 */
export async function loadBilledLast7Days(admin: SupabaseClient, profile: Parameters<typeof buildReportContext>[1]): Promise<number | null> {
  return buildReportContext(admin, profile)
    .then((ctx) => runReport(admin, ctx, { dataset: 'revenue', mode: 'summary', groupBy: null, metric: { kind: 'sum', column: 'billed' }, date: { preset: '7d' }, filters: [], sortDesc: true }))
    .then((r) => r.summary?.value ?? 0)
    .catch((e) => { console.error('billed last 7 days failed', e); return null })
}
