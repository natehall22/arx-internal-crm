/**
 * LiDAR measurement ingestion — production job context.
 *
 * iOS companion app endpoint. Mirror of the opportunity-context endpoint
 * for the ops/production workflow where a job already exists.
 *
 * POST /api/ops/jobs/:id/measure/lidar
 * Authorization: Bearer <supabase_access_token>
 * Content-Type: application/json
 *
 * Body: LidarMeasurePayload (see lib/lidar-measure-ingest.ts)
 */

import { jobHiddenFrom } from '@/lib/category-scope'
import { NextRequest, NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { resolveOpsAccess } from '@/lib/ops-access'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'
import { exteriorMeasureErrorStatus, loadExteriorMeasure, resolveJobMeasureContext } from '@/lib/exterior-measure-api'
import { ingestLidarPayload, ingestRefusal, type LidarMeasurePayload } from '@/lib/lidar-measure-ingest'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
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
    if (!context) {
      return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    }

    const body: LidarMeasurePayload = await request.json().catch(() => null)
    if (!body || !Array.isArray(body.elevations) || body.elevations.length === 0) {
      return NextResponse.json(
        { error: 'Request body must include at least one elevation in the elevations array.' },
        { status: 400 }
      )
    }

    if (body.elevations.length > 60) {
      return NextResponse.json({ error: 'A scan can carry at most 60 walls.' }, { status: 400 })
    }

    const result = await ingestLidarPayload(supabase, {
      orgId: profile.org_id,
      opportunityId: context.opportunityId,
      jobId: context.jobId,
      userId: authUser.id,
      userName: profile.full_name ?? null,
      payload: body,
    })
    const refusal = ingestRefusal(result)
    if (refusal) return NextResponse.json(refusal.body, { status: refusal.status })
    const { reportId, elevationIds, created, updated, keptOld, replaced, skipped } = result

    const measure = await loadExteriorMeasure(supabase, {
      orgId: profile.org_id,
      opportunityId: context.opportunityId,
      jobId: context.jobId,
    })

    return NextResponse.json({
      success: true,
      reportId,
      elevationIds,
      created,
      updated,
      // Walls left alone because the rep chose Keep old, and walls replaced on the rep's confirmation.
      keptOld,
      replaced,
      skipped,
      ...measure,
    })
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'LiDAR ingest failed'
    console.error('LiDAR ingest (job):', error)
    return NextResponse.json({ error: message }, { status: exteriorMeasureErrorStatus(error) })
  }
}
