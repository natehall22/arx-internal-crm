import { jobHiddenFrom } from '@/lib/category-scope'
import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'
import { resolveOpsAccess } from '@/lib/ops-access'
import {
  exteriorMeasureErrorMessage,
  exteriorMeasureErrorStatus,
  resolveJobMeasureContext,
} from '@/lib/exterior-measure-api'
import { applyPendingDecision } from '@/lib/exterior-measure-pending'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// POST { elevation_id | wall_id, action: accept | dismiss | add_wall | ignore_wall, received_at } — decide about a held scan.
export async function POST(request: Request, { params }: { params: { id: string } }) {
  try {
    const { profile, authUser } = await requireAuthApi()
    if (await jobHiddenFrom(createServiceClient(), profile, params.id)) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    const roofMeasureOff = await orgFeatureOffResponse(profile.org_id, 'roofMeasure')
    if (roofMeasureOff) return roofMeasureOff
    const supabase = createServiceClient()
    const { canJobBoard } = await resolveOpsAccess(supabase, authUser.id, profile)
    if (!canJobBoard) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const context = await resolveJobMeasureContext(supabase, profile.org_id, params.id)
    if (!context) return NextResponse.json({ error: 'Linked opportunity not found for job' }, { status: 404 })

    const body = await request.json().catch(() => null)
    const result = await applyPendingDecision({ supabase, context, userId: authUser.id, body })
    return NextResponse.json({ success: true, ...result })
  } catch (error: unknown) {
    console.error('Failed to resolve pending scan (job):', error)
    return NextResponse.json({ error: exteriorMeasureErrorMessage(error, 'Failed to update the scan') }, { status: exteriorMeasureErrorStatus(error) })
  }
}
