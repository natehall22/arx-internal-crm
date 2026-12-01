import { dealHiddenFrom } from '@/lib/category-scope'
import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'
import {
  canAccessOpportunityMeasure,
  exteriorMeasureErrorMessage,
  exteriorMeasureErrorStatus,
  resolveOpportunityMeasureContext,
} from '@/lib/exterior-measure-api'
import { resolvePendingScan } from '@/lib/exterior-measure-pending'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// POST { elevation_id, action: 'accept' | 'dismiss', received_at } — decide about a "new scan available" wall.
export async function POST(request: Request, { params }: { params: { id: string } }) {
  try {
    const { profile, authUser } = await requireAuthApi()
    if (await dealHiddenFrom(createServiceClient(), profile, params.id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const roofMeasureOff = await orgFeatureOffResponse(profile.org_id, 'roofMeasure')
    if (roofMeasureOff) return roofMeasureOff
    const supabase = createServiceClient()
    const context = await resolveOpportunityMeasureContext(supabase, profile.org_id, params.id)
    if (!context) return NextResponse.json({ error: 'Opportunity not found' }, { status: 404 })
    if (!canAccessOpportunityMeasure(profile, context.subject)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const body = await request.json().catch(() => null)
    const action = body?.action
    if (!body || !UUID_RE.test(String(body.elevation_id)) || (action !== 'accept' && action !== 'dismiss')) {
      return NextResponse.json({ error: 'elevation_id and action (accept or dismiss) are required.' }, { status: 400 })
    }
    const result = await resolvePendingScan({
      supabase,
      context,
      userId: authUser.id,
      elevationId: body.elevation_id,
      action,
      receivedAt: typeof body.received_at === 'string' ? body.received_at : null,
    })
    return NextResponse.json({ success: true, ...result })
  } catch (error: unknown) {
    console.error('Failed to resolve pending scan (opportunity):', error)
    return NextResponse.json({ error: exteriorMeasureErrorMessage(error, 'Failed to update the scan') }, { status: exteriorMeasureErrorStatus(error) })
  }
}
