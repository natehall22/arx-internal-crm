/**
 * The one door for the permit routes. See: the job board. Change: `jobs:edit` (the same people as the three buttons before the list).
 * Fees: only who may see the job's money. Field roles and trade partners have neither. Another company's job is "not found".
 * Each route then asks the shared gate itself (`jobHiddenFrom`: own records for closers, work categories), where the guard test looks for it.
 */
import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { maySeeCostFiles } from '@/lib/cost-file-access'
import type { PermitCtx, PermitFail } from '@/lib/job-permits-db'
import { resolveOpsAccess } from '@/lib/ops-access'
import { createServiceClient } from '@/lib/supabase/service'
import { orgDb } from '@/lib/supabase/org-db'

type Session = Awaited<ReturnType<typeof requireAuthApi>>
export type PermitDoor = { ok: true; admin: ReturnType<typeof createServiceClient>; ctx: PermitCtx; profile: Session['profile']; canEdit: boolean } | { ok: false; response: NextResponse }

const no = (error: string, status: number): PermitDoor => ({ ok: false, response: NextResponse.json({ error }, { status }) })

export async function permitDoor(jobId: string, needs: 'see' | 'edit'): Promise<PermitDoor> {
  let session: Session
  try {
    session = await requireAuthApi()
  } catch {
    return no('Unauthorized', 401)
  }
  const { authUser, profile } = session
  const admin = createServiceClient()
  const access = await resolveOpsAccess(admin, authUser.id, profile)
  if (!(needs === 'edit' ? access.canEditJobs : access.canJobBoard)) return no('Forbidden', 403)
  const { data: job, error } = await orgDb(admin, profile.org_id).from('production_jobs').select('id').eq('id', jobId).maybeSingle()
  if (error) {
    console.error('[job permits] job', jobId, error)
    return no('Could not load. Try again.', 500)
  }
  if (!job) return no('Job not found', 404)
  return { ok: true, admin, profile, canEdit: access.canEditJobs, ctx: { orgId: profile.org_id, userId: profile.id, jobId, canSeeMoney: access.canViewJobFinancials, seesCostFiles: await maySeeCostFiles(admin, profile) } }
}

export const jobNotFound = () => NextResponse.json({ error: 'Job not found' }, { status: 404 })
export const permitFail = (f: PermitFail) => NextResponse.json({ error: f.error }, { status: f.status })
export const requestKey = (v: unknown): string | null => (typeof v === 'string' && v.length >= 8 && v.length <= 80 ? v : null)
export async function bodyOf(request: Request): Promise<Record<string, unknown>> {
  const b = await request.json().catch(() => null)
  return b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : {}
}
