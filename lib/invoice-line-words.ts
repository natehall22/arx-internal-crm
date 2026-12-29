/**
 * The words on a job invoice's one contract line when nobody typed any: the quote's title, else the company's own name for
 * the trade, else "Contract". Never the raw job type ("mixed", "roofing"). Used only when an invoice is MADE; an invoice
 * that exists keeps its words.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { resolveJobProposalId } from '@/lib/job-sold-scope'
import { loadOrgTrades, MIXED_JOB_TYPE, tradeLabel, type OrgTrade } from '@/lib/org-trades'
import { orgDb } from '@/lib/supabase/org-db'

/** The job columns this needs, beside what the caller already selects. */
export const INVOICE_LINE_JOB_COLUMNS = 'org_id, project_id, linked_proposal_id, accepted_proposal_id, job_type, job_source'

export type InvoiceLineJob = {
  org_id: string
  project_id?: string | null
  linked_proposal_id?: string | null
  accepted_proposal_id?: string | null
  job_type?: string | null
  job_source?: string | null
}

const TITLE_MAX = 120
/** The title a quote starts with when nobody typed one: it names the document, not the work. */
const UNTYPED_TITLE = /^(untitled |new |roofing )?(proposal|quote|bid|estimate)$/i // roofing-ok: the roofing builder's starting title, matched so it is NOT printed

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** Pure: what the job is called, or null when nothing names it. */
export function jobWorkName(quoteTitle: string | null | undefined, jobType: string | null | undefined, trades: readonly Pick<OrgTrade, 'slug' | 'label'>[]): string | null {
  const title = (quoteTitle ?? '').replace(/\s+/g, ' ').trim()
  if (title && !UNTYPED_TITLE.test(title)) return capital(title.slice(0, TITLE_MAX).trim())
  const slug = (jobType ?? '').trim()
  if (!slug || slug === MIXED_JOB_TYPE || slug === 'other') return null
  return capital(tradeLabel(slug, trades).trim()) || null
}

/** Pure: the line. An insurance job's line keeps saying it is the claim amount. */
export function contractLineWords(name: string | null, insurance: boolean): string {
  if (insurance) return name ? `${name} - Insurance Claim Amount` : 'Insurance Claim Amount' // roofing-ok: only an insurance job
  return name ? `${name} - Per Contract` : 'Contract'
}

/** The line for this job. A title or trade list that can't be read never stops the invoice: the next best words are used. */
export async function contractLineForJob(admin: SupabaseClient, job: InvoiceLineJob): Promise<string> {
  let title: string | null = null
  try {
    const proposalId = await resolveJobProposalId(admin, job.org_id, job)
    if (proposalId) {
      const { data } = await orgDb(admin, job.org_id).from('proposals').select('title').eq('id', proposalId).maybeSingle()
      title = (data as { title?: string | null } | null)?.title ?? null
    }
  } catch (e) {
    console.error('invoice line: quote title not read', (e as Error).message)
  }
  const trades = await loadOrgTrades(admin, job.org_id).catch(() => [] as OrgTrade[])
  return contractLineWords(jobWorkName(title, job.job_type, trades), job.job_source === 'insurance')
}
