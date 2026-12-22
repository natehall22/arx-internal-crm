import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { requireAuthApi } from '@/lib/auth'
import { CREW_WORK_FINISHED_MESSAGE, crewAccessClosedNow } from '@/lib/crew-link'
import { loadSubForUser, loadSubJobDetail } from '@/lib/sub-portal'
import { orgDb } from '@/lib/supabase/org-db'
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

// Allow sub to update job status (start/complete)
export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const { profile } = await requireAuthApi()
    const supabase = createClient()
    const body = await request.json()

    // Who and which job: read on the server (lib/sub-portal.ts), never through the sub's own token.
    const sub = await loadSubForUser(createServiceClient(), profile)
    if (!sub) {
      return NextResponse.json({ error: 'Not a sub contractor' }, { status: 403 })
    }
    const subId = sub.subId
    const { data: jobRow } = await orgDb(createServiceClient(), sub.orgId)
      .from('production_jobs')
      .select('id, status, completed_at, cancelled_at')
      .eq('id', params.id)
      .eq('assigned_sub_id', subId)
      .maybeSingle()
    const job = jobRow as { id: string; status: string; completed_at: string | null; cancelled_at: string | null } | null

    if (!job) {
      return NextResponse.json({ error: 'Job not found or not assigned to you' }, { status: 404 })
    }
    if (await crewAccessClosedNow(createServiceClient(), sub.orgId, { jobStatus: job.status, jobCompletedAt: job.completed_at, jobCancelledAt: job.cancelled_at })) {
      return NextResponse.json({ error: CREW_WORK_FINISHED_MESSAGE }, { status: 410 })
    }

    // Only allow specific status transitions
    const allowedTransitions: Record<string, string[]> = {
      scheduled: ['in_progress'],
      in_progress: ['complete'],
    }

    if (body.status) {
      const allowed = allowedTransitions[job.status] || []
      if (!allowed.includes(body.status)) {
        return NextResponse.json({ 
          error: `Cannot change status from ${job.status} to ${body.status}` 
        }, { status: 400 })
      }
    }

    // Build update object
    const updates: any = {}
    if (body.status) updates.status = body.status
    if (body.status === 'in_progress') updates.started_at = new Date().toISOString()
    if (body.status === 'complete') {
      updates.completed_at = new Date().toISOString()
      updates.completion_notes = body.completion_notes || null
    }

    const { error } = await supabase
      .from('production_jobs')
      .update(updates)
      .eq('id', params.id)
      .eq('assigned_sub_id', subId)

    if (error) {
      console.error('Error updating job:', error)
      return NextResponse.json({ error: 'Failed to update job' }, { status: 500 })
    }

    return NextResponse.json({ success: true })

  } catch (error) {
    console.error('Error in sub job update API:', error)
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
}
