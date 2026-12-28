/**
 * The sales tax inside each job's signed price, for profit and margin: many jobs at once, the same rule the commission base uses
 * (`salesTaxInSale`: the quote's tax, or the tax an uploaded contract states). Read only; server only. A failed read throws: a
 * profit with the tax guessed at 0 would be wrong without saying so.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { SALE_AGREEMENT_TYPES, salesTaxInSale } from '@/lib/job-commission-base'
import { selectIn } from '@/lib/supabase-fetch-all-pages'

type Job = { id: string; project_id: string | null; linked_proposal_id: string | null; accepted_proposal_id: string | null }
type Contract = { proposal_id: string | null; opportunity_id: string | null; signing_steps?: unknown }
const some = (ids: Array<string | null | undefined>) => Array.from(new Set(ids.filter((x): x is string => typeof x === 'string' && x !== '')))

/** Dollars of sales tax per job id; a job with none is left out. */
export async function loadContractTaxByJob(admin: SupabaseClient, orgId: string, jobIds: readonly string[]): Promise<Map<string, number>> {
  const ids = some([...jobIds])
  const out = new Map<string, number>()
  if (ids.length === 0) return out
  const jobs = await selectIn<Job>(ids, (chunk) => admin.from('production_jobs').select('id, project_id, linked_proposal_id, accepted_proposal_id').eq('org_id', orgId).in('id', chunk))
  const projects = await selectIn<{ id: string; opportunity_id: string | null }>(some(jobs.map((j) => j.project_id)), (chunk) => admin.from('projects').select('id, opportunity_id').eq('org_id', orgId).in('id', chunk))
  const dealOf = new Map(projects.map((p) => [p.id, p.opportunity_id]))
  const quoteOf = (j: Job) => j.linked_proposal_id ?? j.accepted_proposal_id
  const signed = (column: 'proposal_id' | 'opportunity_id', of: string[]) =>
    selectIn<Contract>(of, (chunk) => admin.from('order_form_contracts').select('proposal_id, opportunity_id, signing_steps').eq('org_id', orgId).eq('status', 'completed').in('agreement_type', [...SALE_AGREEMENT_TYPES]).in(column, chunk))
  const [byQuote, byDeal] = await Promise.all([signed('proposal_id', some(jobs.map(quoteOf))), signed('opportunity_id', some(projects.map((p) => p.opportunity_id)))])
  // The commission base's own order (lib/job-commission-base.ts loadSignedSaleInputs): the job's quote first, else its deal.
  const contractsOf = (j: Job): Contract[] => {
    const own = quoteOf(j) ? byQuote.filter((c) => c.proposal_id === quoteOf(j)) : []
    const deal = j.project_id ? dealOf.get(j.project_id) : null
    return own.length ? own : deal ? byDeal.filter((c) => c.opportunity_id === deal) : []
  }
  const taxQuote = new Map(jobs.map((j) => [j.id, quoteOf(j) ?? contractsOf(j).find((c) => c.proposal_id)?.proposal_id ?? null]))
  const quotes = await selectIn<{ id: string; tax_amount: number | string | null }>(some(Array.from(taxQuote.values())), (chunk) => admin.from('proposals').select('id, tax_amount').eq('org_id', orgId).in('id', chunk))
  const taxOf = new Map(quotes.map((q) => [q.id, Number(q.tax_amount) || 0]))
  for (const j of jobs) {
    const tax = salesTaxInSale(contractsOf(j), taxOf.get(taxQuote.get(j.id) ?? '') ?? 0)
    if (tax !== 0) out.set(j.id, tax)
  }
  return out
}
