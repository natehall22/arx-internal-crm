import type { SupabaseClient } from '@supabase/supabase-js'

import { loadJobCollectionFacts } from '@/lib/insurance-claims/db'
import { newestContractFile } from '@/lib/contracts/contract-file'
import { UPLOAD_SPOT } from '@/lib/contracts/contract-file-types'
import { canRecordMoney } from '@/lib/financials-access'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { jobCatchUpDeps } from '@/lib/job-catch-up-db'
import { deriveMaterialsState } from '@/lib/job-materials-state'
import { jobNextStep, type JobTab, type NextStepInput } from '@/lib/job-tabs'
import { DEFAULT_TIMEZONE, todayYmd } from '@/lib/timezone'
import type { FileTab } from '@/lib/customer-file/access'

/** `href` = a spot inside the tab (the button goes there). `waiting` = nothing for this viewer to press: the label is shown as words. */
/** `act` = the job section does it when tapped (lib/customer-file/quick-events.ts askJobAction); without it the button only goes there. */
/** `jobTab` = which of the job's own tabs does it (with `tab: 'job'`); left out = Overview. */
export type Next = { label: string; tab: FileTab; jobTab?: JobTab; href?: string; waiting?: boolean; act?: 'schedule' | 'complete' | 'collect' | 'resume' } | null
/** A saved signed contract whose job was not made. `unfinished` = the sale is recorded; else the file still waits for its price or credit. */
export type Upload = { unfinished: boolean; waitingFile: string | null; mayFinish: boolean }
type Job = { id: string; status: string; scheduled_date: string | null; materials_status: string | null; materials_step?: boolean; sale_amount?: number | null; allow_close_with_balance?: boolean | null; close_balance_by?: string | null }
/** What the one paid-in-full rule (lib/job-collection.ts) says about a finished job, or 'hidden' when the viewer has no billing access. */
export type Collection = { paidInFull: boolean } | null | 'hidden'

/**
 * The file header's next step when the deal has a job: the SAME rule the job section uses (lib/job-tabs.ts jobNextStep), so the two
 * can never disagree. `stage` is the stepper's own next: kept for a finished job and for "Mark installed", which only shows from the
 * install day. A finished job never says "Collect payment" once it is paid in full, and says nothing about money to a viewer without
 * billing access. Null = nothing to do yet. A failed read keeps the stepper's answer.
 */
export function pickJobNext(job: Job, stage: Next, input: NextStepInput, collection: Collection = null): Next {
  if (job.status === 'complete' && stage?.tab === 'money') {
    if (collection === 'hidden') return null
    return collection?.paidInFull ? { label: 'Mark collected', tab: 'job', act: 'collect' } : stage
  }
  if (job.status === 'complete' || job.status === 'collected' || job.status === 'cancelled') return stage
  if (job.status === 'on_hold') return { label: 'Resume the job', tab: 'job', act: 'resume' }
  const n = jobNextStep(input)
  if (n.tab === 'materials') return { label: n.text, tab: 'job', jobTab: 'materials' }
  if (n.tab === 'crews' && job.status !== 'in_progress') return { label: n.text.startsWith('A crew') ? 'Update the crew date' : n.text, tab: 'job', jobTab: 'crews', ...(n.text === 'Schedule the crew' ? { act: 'schedule' as const } : {}) }
  if (job.status === 'in_progress' || (!!job.scheduled_date && job.scheduled_date.slice(0, 10) <= input.todayYmd)) return stage
  return null
}

/**
 * Who may finish it, as the upload route decides (app/api/opportunities/[id]/contract): nobody barred from sales documents. A file still
 * waiting for its price also needs the office (money:record) unless a quote the customer was given can supply the price.
 */
export async function loadUpload(
  admin: SupabaseClient,
  orgId: string,
  dealId: string,
  who: { userId: string; profile: Parameters<typeof canRecordMoney>[1] },
  facts: { unfinished: boolean; signed: boolean; quoteGiven: boolean }
): Promise<Upload | null> {
  try {
    if (!facts.unfinished && facts.signed) return null
    const waiting = facts.unfinished ? null : await newestContractFile(admin, orgId, dealId)
    if (!facts.unfinished && !waiting) return null
    const barred = await resolveSalesDocAccessBarred(admin, who.userId, who.profile as Parameters<typeof resolveSalesDocAccessBarred>[2])
    const mayFinish = !barred && (facts.unfinished || facts.quoteGiven || (await canRecordMoney(admin, who.profile)))
    return { unfinished: facts.unfinished, waitingFile: waiting?.name ?? null, mayFinish }
  } catch (e) {
    console.error('[customer-file] saved contract check failed', e)
    return null
  }
}

/** The header's next step while a saved contract has no job. */
export function uploadNext(upload: Upload | null, stage: Next, base: string): Next {
  if (!upload) return stage
  if (!upload.mayFinish) return { label: 'Waiting on the office', tab: 'sales', waiting: true }
  return { label: 'Create the job', tab: 'sales', href: `${base}/sales?fix=spot&at=${UPLOAD_SPOT}&why=${encodeURIComponent('Finish here')}` }
}

/** True when the job's next step needs its trades, materials or payments read. The other states are answered by the status alone. */
export function jobNextNeedsReads(status: string, stage: Next): boolean {
  if (status === 'complete') return stage?.tab === 'money'
  return !['collected', 'cancelled', 'on_hold'].includes(status)
}

export async function jobFileNext(admin: SupabaseClient, orgId: string, job: Job, stage: Next, canBill: boolean): Promise<Next> {
  try {
    // pickJobNext answers these before it looks at anything read, so nothing is.
    if (!jobNextNeedsReads(job.status, stage)) return pickJobNext(job, stage, { jobStatus: job.status, materialsKey: 'received', trades: [], todayYmd: '', balanceOwedCents: null, materialsStep: false, allowed: [] })
    if (job.status === 'complete' && stage?.tab === 'money') {
      const facts = canBill ? await loadJobCollectionFacts(admin, { id: job.id, sale_amount: job.sale_amount ?? null, allow_close_with_balance: job.allow_close_with_balance ?? null, close_balance_by: job.close_balance_by ?? null }) : null
      return pickJobNext(job, stage, { jobStatus: job.status, materialsKey: 'received', trades: [], todayYmd: todayYmd(DEFAULT_TIMEZONE), balanceOwedCents: null, materialsStep: true, allowed: [] }, canBill ? facts : 'hidden')
    }
    const [trades, materials] = await Promise.all([
      admin.from('work_orders').select('status, scheduled_date, install_days').eq('job_id', job.id).eq('org_id', orgId),
      jobCatchUpDeps.materialsState(admin, orgId, job.id, job.materials_status, { roofMaterials: true }).catch(() => deriveMaterialsState({ stored: job.materials_status })),
    ])
    if (trades.error) return stage
    return pickJobNext(job, stage, {
      jobStatus: job.status,
      materialsKey: materials.key,
      trades: (trades.data ?? []) as NextStepInput['trades'],
      todayYmd: todayYmd(DEFAULT_TIMEZONE),
      balanceOwedCents: null,
      materialsStep: job.materials_step !== false,
      allowed: ['crews', 'materials'],
    })
  } catch (e) {
    console.error('[customer-file] job next step failed', e)
    return stage
  }
}
