/**
 * Profit by division without the sales tax inside signed prices. The view (rpt_division_pnl) already leaves out tax billed on
 * invoices, but books a signed job at its full price, tax included. The tax comes off that job's own Revenue line (its division,
 * its day), so every profit and margin in the CRM follows one rule: before sales tax. Server only; a failed read throws.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadContractTaxByJob } from '@/lib/job-contract-tax'
import { roundMoney } from '@/lib/money'
import { fetchSupabaseAllPages, selectIn } from '@/lib/supabase-fetch-all-pages'

type Row = Record<string, unknown>
type Billed = { reference: string | null; event_date: string; trade: string | null; billed: number | string }

export const DIVISION_TAX_SOURCE = ['entry_date', 'division', 'line', 'revenue', 'profit'] as const

export async function takeOutContractTax(admin: SupabaseClient, orgId: string, rows: Row[], start: string | null, end: string | null): Promise<void> {
  const revenue = rows.filter((r) => r.line === 'Revenue')
  if (revenue.length === 0) return
  const billed = await fetchSupabaseAllPages<Billed>((from, to) => {
    let q = admin.from('rpt_revenue').select('reference, event_date, trade, billed').eq('org_id', orgId).eq('entry', 'Billed').eq('work_type', 'Jobs').neq('service', 'Sales tax')
    if (start) q = q.gte('event_date', start.slice(0, 10))
    if (end) q = q.lte('event_date', end.slice(0, 10))
    return q.order('revenue_id').range(from, to)
  })
  const numbers = Array.from(new Set(billed.map((b) => b.reference).filter((x): x is string => !!x)))
  const jobs = await selectIn<{ id: string; job_number: string; sale_amount: number | string | null; status: string; billing_mode?: string | null }>(numbers, (chunk) => admin.from('production_jobs').select('id, job_number, sale_amount, status, billing_mode').eq('org_id', orgId).in('job_number', chunk))
  // Billed by its signed price (not by the hour, not by invoices): only that price has the tax inside.
  const signed = jobs.filter((j) => j.status !== 'cancelled' && j.billing_mode !== 'time_materials' && Number(j.sale_amount) > 0)
  const taxes = await loadContractTaxByJob(admin, orgId, signed.map((j) => j.id))
  for (const j of signed) {
    const tax = taxes.get(j.id)
    const line = tax ? billed.find((b) => b.reference === j.job_number && roundMoney(Number(b.billed)) === roundMoney(Number(j.sale_amount))) : undefined
    if (!tax || !line) continue
    const day = String(line.event_date).slice(0, 10)
    const sameDay = revenue.filter((r) => String(r.entry_date).slice(0, 10) === day)
    // The view's own rule: a trade that is not one of the company's divisions is under No division.
    const row = sameDay.find((r) => r.division === line.trade) ?? sameDay.find((r) => String(r.division).startsWith('No division'))
    if (!row) continue // The report's own filter left that division out.
    row.revenue = roundMoney(Number(row.revenue) - tax)
    row.profit = roundMoney(Number(row.profit) - tax)
  }
}
