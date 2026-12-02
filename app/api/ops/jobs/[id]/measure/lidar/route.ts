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
import { loadExteriorMeasure, resolveJobMeasureContext } from '@/lib/exterior-measure-api'
import { ingestLidarPayload, ingestWroteSomething, type LidarMeasurePayload } from '@/lib/lidar-measure-ingest'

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

    const { reportId, elevationIds, created, updated, held, skipped } = await ingestLidarPayload(supabase, {
      orgId: profile.org_id,
      opportunityId: context.opportunityId,
      jobId: context.jobId,
      userId: authUser.id,
      payload: body,
    })

    if (!ingestWroteSomething({ created, updated, held })) {
      return NextResponse.json(
        {
          error:
            skipped > 0 && held.length === 0
              ? 'The scan did not contain any measurable walls. Nothing was saved.'
              : 'The scan could not be saved: the office measure update has not been applied yet, so nothing was written. Tell the office and scan again after it is applied.',
        },
        { status: skipped > 0 && held.length === 0 ? 400 : 409 }
      )
    }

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
      // Walls a person already reviewed or edited keep their numbers; the scan waits as "new scan available".
      held,
      skipped,
      ...measure,
    })
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'LiDAR ingest failed'
    console.error('LiDAR ingest (job):', error)
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
