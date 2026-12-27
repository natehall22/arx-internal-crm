/**
 * A completed job that the recorded payments cover moves to Collected — on the server, from the two places that can make it
 * true: a payment being written (`recordJobPayment`) and a job becoming Complete (the office PATCH, the sub's own). Server only.
 *
 * "Paid" is the one rule (lib/job-collection.ts), by payments only: closing with a balance stays the owner's force-paid route.
 * A person who moved the job out of Collected by hand keeps it that way until someone marks it Collected again.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import type { FieldChange } from '@/lib/change-log'
import { jobCollections } from '@/lib/job-collection-db'
import { jobPatchChanges, jobStatusWord, recordJobChanges, splitStatusChange } from '@/lib/job-changes'
import { getJobPaymentSummary } from '@/lib/job-payments'
import { projectStatusForJobStatus } from '@/lib/job-status'
import { orgDb } from '@/lib/supabase/org-db'

/**
 * Was the job last moved out of Collected by a person? Read from the recorded status changes (Undo payment records none, so
 * a job it sent back is collected again once paid). A history that cannot be read answers yes: better left for a person.
 */
async function reopenedByHand(admin: SupabaseClient, orgId: string, jobId: string): Promise<boolean> {
  const { data, error } = await orgDb(admin, orgId)
    .from('production_job_changes')
    .select('changed_at, changes')
    .eq('job_id', jobId)
    .in('source', ['status', 'schedule'])
    .order('changed_at', { ascending: false })
    .limit(200)
  if (error) {
    console.error('[job-collect] history not read', jobId, error.message)
    return true
  }
  const collected = jobStatusWord('collected')
  for (const row of (data ?? []) as Array<{ changes: FieldChange[] | null }>) {
    const change = (row.changes ?? []).find((c) => c.field === 'status')
    if (change?.new === collected) return false
    if (change?.old === collected) return true
  }
  return false
}

/**
 * Returns true when this call moved the job. Safe to call any number of times; only a `complete` job ever moves (never a
 * cancelled, paused or unfinished one). Never throws: a payment or a completion does not fail because of this.
 */
export async function collectIfPaid(admin: SupabaseClient, orgId: string, jobId: string, actorUserId: string | null): Promise<boolean> {
  try {
    const db = orgDb(admin, orgId)
    const { data } = await db.from('production_jobs').select('status, project_id').eq('id', jobId).maybeSingle()
    const job = data as { status: string; project_id: string | null } | null
    if (job?.status !== 'complete') return false
    if (!(await getJobPaymentSummary(admin, jobId))?.paid_by_payments) return false
    if (await reopenedByHand(admin, orgId, jobId)) return false

    // Conditional on still being complete: two payments at once, or a cancel in between, move it once or not at all.
    const { data: moved, error } = await db.from('production_jobs').update({ status: 'collected' }).eq('id', jobId).eq('status', 'complete').select('id')
    if (error) throw new Error(error.message)
    if (!moved?.length) return false
    // Undo payment at the same instant may have looked before the move and left the job alone: look again, and put it back.
    // Before the history line, so this is not later read as a person reopening it.
    // This read throws when it fails (the summary above reads "nothing paid" then): only payments really read put a job back.
    const after = await jobCollections(admin, orgId, [jobId]).catch((e) => {
      console.error('[job-collect] second paid check not read, left collected', jobId, e instanceof Error ? e.message : e)
      return null
    })
    if (after?.get(jobId)?.paidByPayments === false) {
      const { error: backError } = await db.from('production_jobs').update({ status: 'complete' }).eq('id', jobId).eq('status', 'collected')
      if (backError) throw new Error(backError.message)
      return false
    }

    const { status } = splitStatusChange(jobPatchChanges({ status: 'complete' }, { status: 'collected' }))
    await recordJobChanges(admin, orgId, jobId, actorUserId, 'status', status, actorUserId ? null : 'Paid in full')
    if (job.project_id) {
      const { error: projectError } = await db.from('projects').update({ status: projectStatusForJobStatus('collected') }).eq('id', job.project_id)
      if (projectError) console.error('[job-collect] project status sync failed', jobId, projectError.message)
    }
    return true
  } catch (e) {
    console.error('[job-collect] not moved to collected', jobId, e instanceof Error ? e.message : e)
    return false
  }
}
