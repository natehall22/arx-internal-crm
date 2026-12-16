import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { syncOrgSetterRampGates, syncSetterFloorBonuses } from '@/lib/sync-setter-ramp-core'
import { verifyCronSecret } from '@/lib/cron-auth'
import { loadCronOrgIds } from '@/lib/cron-orgs'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { settleEndedHeats } from '@/lib/sisu-heats'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const authFailure = verifyCronSecret(request, 'sync-setter-ramp')
  if (authFailure) return authFailure

  const admin = createServiceClient()

  const { data: orgRows, error: orgError } = await admin
    .from('setter_ramp_enrollments')
    .select('org_id')
    .eq('status', 'active')

  if (orgError) {
    console.error('[cron/sync-setter-ramp] Failed to fetch active orgs:', orgError.message)
    return NextResponse.json({ error: orgError.message }, { status: 500 })
  }

  // Only companies a background job may run for (lib/cron-orgs: active users, inside the deployment fence).
  let cronOrgIds: Set<string>
  try {
    cronOrgIds = await loadCronOrgIds(admin)
  } catch (err) {
    console.error('[cron/sync-setter-ramp] Failed to load orgs:', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'orgs fetch failed' }, { status: 500 })
  }
  // Sisu heats that have ended are settled here too (one hourly Sisu job, no new cron): final counts for every eligible
  // rep, qualification, then the heat moves to completed — so winning never depends on a rep opening the page.
  const heats = { settled: 0, qualified: 0 }
  for (const orgId of Array.from(cronOrgIds)) {
    try {
      if (!(await isOrgFeatureOn(orgId, 'incentives'))) continue
      const r = await settleEndedHeats(admin, orgId)
      heats.settled += r.settled
      heats.qualified += r.qualified
    } catch (err) {
      console.error(`[cron/sync-setter-ramp] heat settle error for org ${orgId}:`, err instanceof Error ? err.message : err)
    }
  }

  const orgIds = Array.from(new Set((orgRows ?? []).map((r) => r.org_id as string))).filter((id) => cronOrgIds.has(id))
  if (orgIds.length === 0) {
    return NextResponse.json({ orgs: 0, gates: null, floorBonuses: null, heats })
  }

  let weeksSynced = 0
  let floorWins = 0
  let commissionWins = 0
  let held = 0

  for (const orgId of orgIds) {
    try {
      const gateResult = await syncOrgSetterRampGates(admin, orgId)
      weeksSynced += gateResult.weeksSynced
    } catch (err) {
      console.error(`[cron/sync-setter-ramp] gate sync error for org ${orgId}:`, err instanceof Error ? err.message : err)
    }

    try {
      // Floor-vs-commission reconciliation only resolves once a period is
      // locked — see the KNOWN GAP note on getSetterPeriodCommissionTotal in
      // lib/sync-setter-ramp-core.ts before trusting this in production.
      const floorResult = await syncSetterFloorBonuses(admin, orgId, null)
      floorWins += floorResult.floorWins
      commissionWins += floorResult.commissionWins
      held += floorResult.held
    } catch (err) {
      console.error(`[cron/sync-setter-ramp] floor bonus sync error for org ${orgId}:`, err instanceof Error ? err.message : err)
    }
  }

  return NextResponse.json({
    orgs: orgIds.length,
    gates: { weeksSynced },
    floorBonuses: { floorWins, commissionWins, held },
    heats,
  })
}
