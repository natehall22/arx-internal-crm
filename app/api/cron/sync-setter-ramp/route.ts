import { NextRequest, NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createServiceClient } from '@/lib/supabase/service'
import { syncOrgSetterRampGates, syncSetterFloorBonuses } from '@/lib/sync-setter-ramp-core'
import { verifyCronSecret } from '@/lib/cron-auth'
import { loadCronOrgIds } from '@/lib/cron-orgs'
import { profileAllowedOnThisDeployment } from '@/lib/auth'
import { orgFeatureChecker } from '@/lib/org-features-server'
import { alertStartedHeats, settleEndedHeats } from '@/lib/sisu-heats'
import { runContestHour } from '@/lib/sisu-contests-db'
import { settleWorkPoints } from '@/lib/sisu-work-points-db'

export const dynamic = 'force-dynamic'
/** Pay, heats and contests in one hourly job: the contest part stops cleanly at SETTLE_BUDGET_MS and the next hour carries on. */
export const maxDuration = 300
const SETTLE_BUDGET_MS = 240_000

type PayResult = { orgs: number; gates: { weeksSynced: number } | null; floorBonuses: { floorWins: number; commissionWins: number; held: number } | null; error?: string }

/** Setter-ramp pay gates and floor bonuses (pay). Runs first so a slow heat settle can never starve it. */
async function runPay(admin: SupabaseClient, cronOrgIds: Set<string> | null): Promise<PayResult> {
  if (!cronOrgIds) return { orgs: 0, gates: null, floorBonuses: null, error: 'orgs fetch failed' }
  const { data: orgRows, error: orgError } = await admin.from('setter_ramp_enrollments').select('org_id').eq('status', 'active')
  if (orgError) {
    console.error('[cron/sync-setter-ramp] Failed to fetch active orgs:', orgError.message)
    return { orgs: 0, gates: null, floorBonuses: null, error: orgError.message }
  }
  const orgIds = Array.from(new Set((orgRows ?? []).map((r) => r.org_id as string))).filter((id) => cronOrgIds.has(id))
  if (orgIds.length === 0) return { orgs: 0, gates: null, floorBonuses: null }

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
  return { orgs: orgIds.length, gates: { weeksSynced }, floorBonuses: { floorWins, commissionWins, held } }
}

/**
 * Sisu heats that have ended are settled here too (one hourly Sisu job, no new cron): final counts for every eligible
 * rep, qualification, then the heat moves to completed — so winning never depends on a rep opening the page. Runs
 * AFTER pay, on its own: a failed enrollment read does not stop it, and if the company list fails it settles the
 * companies that have an ended heat, inside the deployment fence.
 */
async function runSettle(admin: SupabaseClient, cronOrgIds: Set<string> | null, deadline: number, planUnread: Set<string>): Promise<{ settled: number; qualified: number; started: number; contestsSettled: number; pointDays: number; pointsFailed: string[]; error?: string }> {
  const heats = { settled: 0, qualified: 0, started: 0, contestsSettled: 0, pointDays: 0, pointsFailed: [] as string[] }
  const incentivesOn = orgFeatureChecker('incentives', planUnread)
  let orgIds: string[]
  if (cronOrgIds) orgIds = Array.from(cronOrgIds)
  else {
    // org-scope-ok: cross-company on purpose — which companies have an ended heat to settle (fenced below)
    const { data, error } = await admin.from('spiff_programs').select('org_id').eq('status', 'active').lt('ends_at', new Date().toISOString())
    if (error) {
      console.error('[cron/sync-setter-ramp] heat settle: failed to list companies:', error.message)
      return { ...heats, error: error.message }
    }
    orgIds = Array.from(new Set((data ?? []).map((r) => r.org_id as string))).filter((id) => profileAllowedOnThisDeployment(id))
  }
  for (const orgId of orgIds) {
    try {
      if (!(await incentivesOn(orgId))) continue
      const r = await settleEndedHeats(admin, orgId)
      heats.settled += r.settled
      heats.qualified += r.qualified
    } catch (err) {
      console.error(`[cron/sync-setter-ramp] heat settle error for org ${orgId}:`, err instanceof Error ? err.message : err)
    }
    // Sisu Phase 2, each on its own (a failure never stops the next): "a heat is starting", then contests (start alerts,
    // settle, cash lines, the KR-97 flag). Contests do nothing until migration 202612160100 is applied.
    try {
      if (!(await incentivesOn(orgId))) continue
      heats.started += await alertStartedHeats(admin, orgId)
      if (Date.now() > deadline) continue
      const c = await runContestHour(admin, orgId, new Date(), deadline)
      heats.contestsSettled += c.settled
    } catch (err) {
      console.error(`[cron/sync-setter-ramp] contest hour error for org ${orgId}:`, err instanceof Error ? err.message : err)
    }
  }
  // Points for work, after every company's heats and contests: each finished day once, a few days later. One settings read when
  // it is off or already paid. A company that fails is named in the answer and the run ends as failed.
  for (const orgId of orgIds) {
    if (Date.now() > deadline) break
    try {
      if (!(await incentivesOn(orgId))) continue
      heats.pointDays += (await settleWorkPoints(admin, orgId, new Date(), deadline)).days
    } catch (err) {
      heats.pointsFailed.push(orgId)
      console.error(`[cron/sync-setter-ramp] work points error for org ${orgId}:`, err instanceof Error ? err.message : err)
    }
  }
  return heats
}

export async function GET(request: NextRequest) {
  const startedAt = Date.now()
  const authFailure = verifyCronSecret(request, 'sync-setter-ramp')
  if (authFailure) return authFailure

  const admin = createServiceClient()

  // Only companies a background job may run for (lib/cron-orgs: active users, inside the deployment fence).
  let cronOrgIds: Set<string> | null = null
  try {
    cronOrgIds = await loadCronOrgIds(admin)
  } catch (err) {
    console.error('[cron/sync-setter-ramp] Failed to load orgs:', err instanceof Error ? err.message : err)
  }

  const pay = await runPay(admin, cronOrgIds)
  const planUnread = new Set<string>() // skipped only because the plan could not be read: the run ends as failed
  const heats = await runSettle(admin, cronOrgIds, startedAt + SETTLE_BUDGET_MS, planUnread)
  const status = pay.error || planUnread.size || heats.pointsFailed.length ? 500 : 200
  return NextResponse.json({ ...pay, heats, ...(planUnread.size ? { planUnread: Array.from(planUnread) } : {}) }, { status })
}
