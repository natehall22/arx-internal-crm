/** What the job page needs to know about a builder's lot job (server only): its agreement, PO, and where it stands (Scheduled → Done → Invoiced → Paid). */
import type { SupabaseClient } from '@supabase/supabase-js'

import { AGREEMENT_NEEDED, lotPipelineIndex, type AgreementStatus } from '@/lib/development-agreements'
import { agreementStatusFor } from '@/lib/development-agreements-db'
import { maySendForms } from '@/lib/signing/access'
import { jobCollections } from '@/lib/job-collection-db'
import { loadLotContext } from '@/lib/lot-jobs'
import { orgDb } from '@/lib/supabase/org-db'

export type LotJobInfo = {
  community: string
  customerId: string | null
  agreement: AgreementStatus
  /** Where to send the development agreement from (null when the person may not). */
  sendHref: string | null
  po: string | null
  stageIndex: number
}

export type LotJobFacts = { status: string | null; scheduled_date: string | null; completed_at: string | null }

/**
 * Pure: the four-step position. Invoiced = an issued invoice exists (a draft is not billed yet). Paid is NOT worked out here: it is
 * the one paid-in-full answer (lib/job-collection.ts; lot jobs are billed by their issued invoices, work not yet billed = still being billed).
 */
export function lotStageIndex(job: LotJobFacts, invoices: ReadonlyArray<{ status: string }>, paidInFull: boolean): number {
  const issued = invoices.filter((i) => i.status !== 'draft' && i.status !== 'void')
  return lotPipelineIndex({
    scheduled: !!job.scheduled_date,
    done: job.status === 'complete' || job.status === 'collected' || !!job.completed_at,
    invoiced: issued.length > 0,
    paid: paidInFull,
  })
}

export async function loadLotJobInfo(admin: SupabaseClient, orgId: string, user: { id: string; role: string; custom_role_id?: string | null }, job: LotJobFacts & { id: string }): Promise<LotJobInfo | null> {
  const lot = await loadLotContext(admin, job.id, orgId)
  if (!lot) return null
  const agreement = lot.customerId ? await agreementStatusFor(admin, orgId, lot.customerId, lot.community).catch(() => AGREEMENT_NEEDED) : AGREEMENT_NEEDED
  const { data } = await orgDb(admin, orgId).from('job_invoices').select('status, total_cents').eq('job_id', job.id)
  const canSend = lot.customerId && agreement.state === 'needed' ? await maySendForms(admin, orgId, user).catch(() => false) : false
  return {
    community: lot.community,
    customerId: lot.customerId,
    agreement,
    sendHref: canSend && lot.customerId ? `/signing/new?customerId=${lot.customerId}&development=${encodeURIComponent(lot.community)}` : null,
    po: lot.po,
    stageIndex: lotStageIndex(job, (data ?? []) as Array<{ status: string }>, (await jobCollections(admin, orgId, [job.id]).catch(() => new Map())).get(job.id)?.paidInFull === true),
  }
}
