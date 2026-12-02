/**
 * LiDAR measurement ingestion — opportunity context.
 *
 * iOS companion app endpoint. The ARX iOS app posts ARKit LiDAR
 * measurements here after an on-site capture session. The server
 * merges them into the existing measure report so ops can review
 * and fine-tune in the web form.
 *
 * POST /api/opportunities/:id/measure/lidar
 * Authorization: Bearer <supabase_access_token>
 * Content-Type: application/json
 *
 * Body: LidarMeasurePayload (see lib/lidar-measure-ingest.ts)
 */

import { dealHiddenFrom } from '@/lib/category-scope'
import { NextRequest, NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'
import { loadExteriorMeasure, resolveOpportunityMeasureContext } from '@/lib/exterior-measure-api'
import { ingestLidarPayload, ingestWroteSomething, type LidarMeasurePayload } from '@/lib/lidar-measure-ingest'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const { profile, authUser } = await requireAuthApi()
    if (await dealHiddenFrom(createServiceClient(), profile, params.id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const roofMeasureOff = await orgFeatureOffResponse(profile.org_id, 'roofMeasure')
    if (roofMeasureOff) return roofMeasureOff
    const supabase = createServiceClient()
    // Sales reps and closers upload from the phone; setters, canvassers, inside sales and field techs never do.
    if (await resolveSalesDocAccessBarred(supabase, authUser.id, profile)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const context = await resolveOpportunityMeasureContext(supabase, profile.org_id, params.id)
    if (!context) {
      return NextResponse.json({ error: 'Opportunity not found' }, { status: 404 })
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
      opportunityId: params.id,
      jobId: context.jobId,
      userId: authUser.id,
      payload: body,
    })

    if (!ingestWroteSomething({ created, updated, held })) {
      // Every wall was empty (the phone found no measurable wall): say so instead of reporting a save that wrote nothing.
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

    // Return the full updated measure so the iOS app can display a confirmation
    const measure = await loadExteriorMeasure(supabase, {
      orgId: profile.org_id,
      opportunityId: params.id,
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
    console.error('LiDAR ingest (opportunity):', error)
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
