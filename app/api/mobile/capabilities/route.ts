import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { effectiveHasPermission, resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { weatherOverlayFeatureEnabled } from '@/lib/weather-footprint'
import { hasInsideSalesQueuePermissionGrant } from '@/lib/inside-sales-follow-up'
import { canSetReferredBy, getPartnerAccess } from '@/lib/referral-partners'
import { createServiceClient } from '@/lib/supabase/service'
import { loadOrgFeatures } from '@/lib/org-features'

export const dynamic = 'force-dynamic'

/**
 * GET /api/mobile/capabilities
 * ARX Sales (iOS) — which tabs/features to show. Driven by effective permissions
 * (Admin → Roles / user permission overrides), not hardcoded role slugs.
 */
export async function GET() {
  try {
    let authContext: Awaited<ReturnType<typeof requireAuthApi>>
    try {
      authContext = await requireAuthApi()
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const admin = createServiceClient()
    const profile = authContext.profile
    const effective = await resolveEffectivePermissionNames(admin, authContext.authUser.id, {
      role: profile.role,
      custom_role_id: profile.custom_role_id ?? null,
    })

    // ARX Sales (iOS) is the field-canvassing app for setters/closers — inside-sales
    // queue workers run their queue from the web app and must not get app access here,
    // even though they share `opportunities:view` with closers for their web queue.
    const isInsideSalesQueueWorker = hasInsideSalesQueuePermissionGrant(effective.permissionNames)

    const canViewOpportunities = effectiveHasPermission(effective, 'opportunities:view') && !isInsideSalesQueueWorker
    // v1: LiDAR measure flow is part of the closer opportunity workflow; keep aligned with list access.
    // Company feature switches (Settings → Features): Roof measuring off hides Measure; the Storm and hail layer switch (which needs door knocking) decides the
    // weather layer. `features` is the full map for app builds that read it (older builds ignore unknown keys).
    const features = await loadOrgFeatures(admin, profile.org_id)
    const canUseMeasure = canViewOpportunities && features.roofMeasure

    return NextResponse.json({
      app_access: !isInsideSalesQueueWorker,
      opportunities_tab: canViewOpportunities,
      measure_tab: canUseMeasure,
      weather_overlay: weatherOverlayFeatureEnabled() && features.canvassWeather,
      // Same rule for the other Canvass map layers: the global env switch AND the company's own (add-on) switch.
      roof_age_layer: process.env.NEXT_PUBLIC_CANVASS_ROOF_AGE === 'true' && features.canvassRoofAge,
      solar_layer: process.env.NEXT_PUBLIC_CANVASS_SOLAR === 'true' && features.canvassSolar,
      // Referred By decides who is paid on a deal: only payroll-attribution roles / partner managers set it.
      referred_by_edit: canSetReferredBy(profile.role, await getPartnerAccess(admin, authContext.authUser.id, profile)),
      features,
    })
  } catch (error) {
    console.error('Mobile capabilities error:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to resolve capabilities' },
      { status: 500 }
    )
  }
}
