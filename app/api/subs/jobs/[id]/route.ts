import { NextRequest, NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { CREW_WORK_FINISHED_MESSAGE, crewAccessClosedNow } from '@/lib/crew-link'
import { loadSubForUser, loadSubJobDetail } from '@/lib/sub-portal'
import { orgDb } from '@/lib/supabase/org-db'
import { collectIfPaid } from '@/lib/job-collect'
import { jobChecklistLock } from '@/lib/job-checklist-db'
import { jobPatchChanges, recordJobChanges, splitStatusChange } from '@/lib/job-changes'
import { projectStatusForJobStatus } from '@/lib/job-status'
import { createServiceClient } from '@/lib/supabase/service'

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const admin = createServiceClient()
  const sub = await loadSubForUser(admin, profile)
  if (!sub) return NextResponse.json({ error: 'Not a sub contractor' }, { status: 403 })
  // lib/sub-portal.ts: the sub's own company, assigned to this sub, and closed once finished (2026-12-22, Nathan).
  const r = await loadSubJobDetail(admin, sub, params.id)
  if (r.kind === 'not_found') return NextResponse.json({ error: 'Job not found or not assigned to you' }, { status: 404 })
  if (r.kind === 'finished') return NextResponse.json({ error: CREW_WORK_FINISHED_MESSAGE }, { status: 410 })
  const { org_id: _org, ...job } = r.job
  void _org
  return NextResponse.json({ job })
}

/**
 * PATCH { status: 'in_progress' | 'complete', completion_notes? } — the signed-in sub starts or finishes one of ITS open jobs.
 * Read and written on the server (service client, the sub's own company, assigned to this sub), never with the sub's token (the
 * token write matched no rows and still said "success"). One conditional update on the expected status (a double tap or a change
 * made by the office meanwhile answers 409), the job's checklist locks "complete" like every other way to finish work, the change
 * goes in the job's History, and the linked project status follows (same as the office job PATCH).
 */
export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const admin = createServiceClient()
  const sub = await loadSubForUser(admin, profile)
  if (!sub) return NextResponse.json({ error: 'Not a sub contractor' }, { status: 403 })
  const body = ((await request.json().catch(() => null)) ?? {}) as { status?: unknown; completion_notes?: unknown }
  const db = orgDb(admin, sub.orgId)
  const { data: jobRow } = await db.from('production_jobs').select('id, status, project_id, completed_at, cancelled_at').eq('id', params.id).eq('assigned_sub_id', sub.subId).maybeSingle()
  const job = jobRow as { id: string; status: string; project_id: string | null; completed_at: string | null; cancelled_at: string | null } | null
  if (!job) return NextResponse.json({ error: 'Job not found or not assigned to you' }, { status: 404 })
  if (await crewAccessClosedNow(admin, sub.orgId, { jobStatus: job.status, jobCompletedAt: job.completed_at, jobCancelledAt: job.cancelled_at })) {
    return NextResponse.json({ error: CREW_WORK_FINISHED_MESSAGE }, { status: 410 })
  }
  const next = typeof body.status === 'string' ? body.status : ''
  if ((SUB_JOB_TRANSITIONS[job.status] ?? []).indexOf(next) < 0) {
    return NextResponse.json({ error: next ? `Cannot change status from ${job.status} to ${next}` : 'Nothing to change' }, { status: 400 })
  }
  if (next === 'complete') {
    const lock = await jobChecklistLock(admin, sub.orgId, job.id)
    if (lock === 'unknown') return NextResponse.json({ error: 'Could not check the job’s checklist. Try again.' }, { status: 503 })
    if (lock) return NextResponse.json({ error: lock }, { status: 409 })
  }
  const now = new Date().toISOString()
  const updates: Record<string, unknown> = { status: next }
  if (next === 'in_progress') updates.started_at = now
  if (next === 'complete') {
    updates.completed_at = now
    updates.completion_notes = typeof body.completion_notes === 'string' ? body.completion_notes.slice(0, 2000) || null : null
  }
  const { data: changed, error } = await db
    .from('production_jobs')
    .update(updates)
    .eq('id', job.id)
    .eq('assigned_sub_id', sub.subId)
    .eq('status', job.status)
    .select('id')
  if (error) {
    console.error('[subs] job status update failed', error)
    return NextResponse.json({ error: 'Failed to update job' }, { status: 500 })
  }
  if (!changed || changed.length === 0) return NextResponse.json({ error: 'This job changed. Reload and try again.' }, { status: 409 })
  // History (never blocks the change) and the linked project's status.
  await recordJobChanges(admin, sub.orgId, job.id, profile.id, 'status', splitStatusChange(jobPatchChanges({ status: job.status }, { status: next })).status).catch((e) => console.error('[subs] history failed', e))
  if (job.project_id) {
    const { error: pErr } = await db.from('projects').update({ status: projectStatusForJobStatus(next) }).eq('id', job.project_id)
    if (pErr) console.error('[subs] project status sync failed', pErr)
  }
  // Already paid: the office sees it Collected. The sub is still told "complete".
  if (next === 'complete') await collectIfPaid(admin, sub.orgId, job.id, profile.id)
  return NextResponse.json({ success: true, status: next })
}

/** What a sub may move its own job to (unchanged from the original portal). */
const SUB_JOB_TRANSITIONS: Record<string, string[]> = { scheduled: ['in_progress'], in_progress: ['complete'] }
