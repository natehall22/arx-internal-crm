import { NextRequest, NextResponse } from 'next/server'
import { loadOrgFeaturesAndProfile } from '@/lib/org-features'
import { createServiceClient } from '@/lib/supabase/service'
import {
  DIDNT_SIT_PIPELINE_PREFIX,
  getInsideSalesCallability,
  getInsideSalesFollowUpKind,
  HANDOFF_INSIDE_SALES_PIPELINE_PREFIX,
  hasActiveInsideSalesFollowUp,
  isActiveInsideSalesQueueStage,
  isInsideSalesRoleLike,
  KNOCKBACK_PIPELINE_PREFIX,
  PUT_BACK_LINE,
  STORM_PIPELINE_PREFIX,
} from '@/lib/inside-sales-follow-up'
import { RETIRE_QUIET_DAYS, retiredLine, shouldAutoRetire, unansweredTries, type AttemptRow } from '@/lib/inside-sales-priority'
import {
  getInspectionOutcomeConfig,
  mergeOrgInspectionOutcomesWithDefaults,
  normalizeInspectionOutcomeId,
} from '@/lib/inspection-outcomes'
import {
  mapLatestInspectionByLeadId,
  mapLatestInspectionByOpportunityId,
  withEffectiveInspectionFields,
  type InspectionStatusRowLike,
} from '@/lib/effective-inspection-state'
import { verifyCronSecret } from '@/lib/cron-auth'
import { loadCronOrgs } from '@/lib/cron-orgs'
import { comingCloseVisits } from '@/lib/close-visit'
import { fetchSupabaseAllPages, selectIn } from '@/lib/supabase-fetch-all-pages'

export const maxDuration = 300
/** One run's time: it stops between two deals at this, and the next hourly run goes on (a moved deal is no longer in the list). */
const BUDGET_MS = 240_000

/**
 * One company's pass. Every read and write stays inside `orgId`: the candidate list is fetched per company, every open deal of it,
 * and every follow-on query is keyed by ids from that list or by `org_id`.
 * Every read that decides something comes BEFORE the first write and throws when it fails: a missing answer would look like "no result
 * saved" and move the wrong deals, so the company is left as it was and the run answers 500 (the cron alarm).
 * Each move is made only while the deal is still as it was read, and only after its booked visits are looked at once more.
 */
async function promoteForOrg(
  admin: ReturnType<typeof createServiceClient>,
  orgId: string,
  orgSettings: any,
  nowIso: string,
  /** Counted as it goes, so a stop half way still reports what was moved. */
  tally: { promoted: number; retired: number },
  outOfTime: () => boolean
): Promise<void> {
  const rawCandidates = await fetchSupabaseAllPages<any>((from, to) =>
    admin
      .from('opportunities')
      .select('id, org_id, lead_id, status, assigned_user_id, follow_up_at, inspection_outcome, inspection_outcome_at, pipeline_stage, leads(homeowner_name, phone, address_text)')
      .eq('org_id', orgId)
      .neq('status', 'won')
      .neq('status', 'lost')
      .order('id')
      .range(from, to)
  )
  const opportunityIds: string[] = rawCandidates.map((opportunity: any) => opportunity.id)
  const leadIds: string[] = Array.from(new Set(rawCandidates.map((opportunity: any) => opportunity.lead_id).filter(Boolean)))

  // Newest first inside a chunk is enough: all of one deal's (or lead's) rows are in its own chunk, and the maps keep the first per key.
  const resultsFor = (column: 'opportunity_id' | 'lead_id', ids: string[]) =>
    selectIn<InspectionStatusRowLike>(ids, (chunk, from, to) =>
      admin
        .from('inspection_status_updates')
        .select('opportunity_id, lead_id, outcome, notes, created_at')
        .eq('org_id', orgId)
        .in(column, chunk)
        .order('created_at', { ascending: false })
        .order('id')
        .range(from, to)
    )
  const [byDeal, byLead] = await Promise.all([resultsFor('opportunity_id', opportunityIds), resultsFor('lead_id', leadIds)])
  const inspectionByOpportunityId = mapLatestInspectionByOpportunityId(byDeal)
  const inspectionByLeadId = mapLatestInspectionByLeadId(byLead)

  const overdueOpportunities: any[] = []
  const retireCandidates: any[] = []

  for (const rawOpportunity of rawCandidates) {
    const opportunity = withEffectiveInspectionFields(
      rawOpportunity,
      inspectionByOpportunityId,
      inspectionByLeadId
    )
    const outcomeId = normalizeInspectionOutcomeId(opportunity.inspection_outcome)
    if (!outcomeId || outcomeId === 'sale') continue
    const inspectionOutcomeRows = mergeOrgInspectionOutcomesWithDefaults(
      orgSettings?.inspection_outcomes
    )
    const pipelineStage = String(opportunity.pipeline_stage || '').trim().toLowerCase()
    const alreadyInInsideSalesQueue = isActiveInsideSalesQueueStage(pipelineStage)

    const followUpKind = getInsideSalesFollowUpKind(opportunity, inspectionOutcomeRows)
    const callability = getInsideSalesCallability(opportunity, inspectionOutcomeRows)

    // Only retire leads already in the inside-sales queue — not rep-working rows due for promotion.
    if (
      followUpKind &&
      callability?.callableNow &&
      hasActiveInsideSalesFollowUp(opportunity, inspectionOutcomeRows) &&
      alreadyInInsideSalesQueue
    ) {
      retireCandidates.push({ ...opportunity, followUpKind })
    }

    if (alreadyInInsideSalesQueue) {
      continue
    }

    if (followUpKind !== 'handoff' || !callability?.callableNow) {
      continue
    }

    overdueOpportunities.push({
      ...opportunity,
      handoffDelayDays: callability.adminHandoffDelayDays,
      outcomeLabel:
        getInspectionOutcomeConfig(inspectionOutcomeRows, opportunity.inspection_outcome)?.label ||
        String(opportunity.inspection_outcome).replace(/_/g, ' '),
    })
  }

  /**
   * Of these deals, the ones with a visit booked: a close visit still to come, or an inspection newer than the saved result. `since` = an
   * inspection older than this no longer counts (one whose result nobody ever saved would hold a deal on the list for good).
   */
  const waitingForVisit = async (deals: any[], since = -Infinity): Promise<Set<string>> => {
    const ids: string[] = deals.map((o) => o.id)
    const [goingBack, inspections] = await Promise.all([
      comingCloseVisits(admin, orgId, ids),
      selectIn<{ opportunity_id: string; scheduled_for: string }>(ids, (chunk, from, to) =>
        admin
          .from('scheduled_appointments')
          .select('opportunity_id, scheduled_for')
          .eq('org_id', orgId)
          .eq('appointment_type', 'inspection')
          .neq('status', 'cancelled')
          .in('opportunity_id', chunk)
          .order('id')
          .range(from, to)
      ),
    ])
    const answeredAt = new Map(deals.map((o) => [o.id, Date.parse(o.inspection_outcome_at || '1970-01-01T00:00:00.000Z')]))
    return new Set([...Array.from(goingBack.keys()), ...inspections.filter((v) => Date.parse(v.scheduled_for) > Math.max(answeredAt.get(v.opportunity_id)!, since)).map((v) => v.opportunity_id)])
  }
  /** Writes only while the deal is as it was read: still open, same stage, same person, same follow-up. True when a row changed. */
  const moveIfUnchanged = async (deal: any, change: Record<string, unknown>): Promise<boolean> => {
    let q = admin.from('opportunities').update(change).eq('id', deal.id).eq('org_id', orgId).neq('status', 'won').neq('status', 'lost')
    for (const column of ['pipeline_stage', 'assigned_user_id', 'follow_up_at'] as const) q = deal[column] == null ? q.is(column, null) : q.eq(column, deal[column])
    const { data, error } = await q.select('id').maybeSingle()
    if (error) console.error('promote-insurance-follow-ups: update error', deal.id, error)
    return !!data
  }

  const promotedIds = new Set<string>()
  const overdueIds: string[] = overdueOpportunities.map((o) => o.id)
  const retireIds: string[] = retireCandidates.map((o) => o.id)
  const stormIds: string[] = retireCandidates.filter((o) => o.followUpKind === 'storm').map((o) => o.id)
  const [attemptRows, storms, putBacks, staff] = await Promise.all([
    selectIn<AttemptRow & { opportunity_id: string }>(retireIds, (chunk, from, to) =>
      admin
        .from('activities')
        .select('opportunity_id, type, created_at, contact_outcome, body, spoke_with')
        .eq('org_id', orgId)
        .in('opportunity_id', chunk)
        .in('type', ['call', 'text'])
        // Deleted rows aren't attempts. Which rows count is `unansweredTries` (lib/inside-sales-priority.ts).
        .is('deleted_at', null)
        .order('created_at', { ascending: false })
        .order('id')
        .range(from, to)
    ),
    // The storms that put a deal back in the queue: its tries from before that do not count against it.
    selectIn<{ opportunity_id: string; created_at: string }>(stormIds, (chunk, from, to) =>
      admin
        .from('storm_opportunity_alerts')
        .select('opportunity_id, created_at')
        .eq('org_id', orgId)
        .eq('routed', true)
        .in('opportunity_id', chunk)
        .order('created_at')
        .order('id')
        .range(from, to)
    ),
    // Someone put it back on the list: tries from before that do not count either.
    selectIn<{ opportunity_id: string; created_at: string }>(retireIds, (chunk, from, to) =>
      admin
        .from('activities')
        .select('opportunity_id, created_at')
        .eq('org_id', orgId)
        .in('opportunity_id', chunk)
        .eq('type', 'status_change')
        .eq('body', PUT_BACK_LINE)
        .order('created_at')
        .order('id')
        .range(from, to)
    ),
    overdueIds.length === 0 ? Promise.resolve([]) : fetchSupabaseAllPages<any>((from, to) =>
      admin
        .from('users')
        .select('id, role, active, custom_roles(name, display_name)')
        .eq('org_id', orgId)
        .eq('active', true)
        .order('id')
        .range(from, to)
    ),
  ])
  // Who the list lets go (`shouldAutoRetire`), worked out before the first write.
  const triesByDeal = new Map<string, AttemptRow[]>()
  for (const row of attemptRows) triesByDeal.set(row.opportunity_id, [...(triesByDeal.get(row.opportunity_id) ?? []), row])
  // The newest of each: read oldest first.
  const stormAt = new Map(storms.map((s) => [s.opportunity_id, s.created_at]))
  const putBackAt = new Map(putBacks.map((s) => [s.opportunity_id, s.created_at]))
  const toRetire = retireCandidates.flatMap((opportunity) => {
    const [storm, back] = [stormAt.get(opportunity.id) ?? null, putBackAt.get(opportunity.id) ?? null]
    const after = back && (!storm || Date.parse(back) > Date.parse(storm)) ? 'put_back' as const : storm ? 'storm' as const : null
    const tries = unansweredTries(triesByDeal.get(opportunity.id) ?? [], after === 'put_back' ? back : storm)
    return shouldAutoRetire({ attemptCount: tries.count, lastAttemptAt: tries.lastAt, followUpAt: opportunity.follow_up_at ?? null }) ? [{ opportunity, tries, after }] : []
  })
  // A visit still to come holds a deal on the list, and so does one that passed this week and waits for its result.
  const weekAgo = Date.now() - RETIRE_QUIET_DAYS * 86_400_000
  const [visitBooked, visitHolds] = await Promise.all([waitingForVisit(overdueOpportunities), waitingForVisit(toRetire.map((x) => x.opportunity), weekAgo)])

  for (const opportunity of overdueOpportunities) {
    if (visitBooked.has(opportunity.id)) continue
    if (outOfTime()) return
    // Again, just before the move: someone may have booked a visit since the list was read.
    if ((await waitingForVisit([opportunity])).size > 0) continue
    if (!(await moveIfUnchanged(opportunity, { pipeline_stage: HANDOFF_INSIDE_SALES_PIPELINE_PREFIX, assigned_user_id: null, follow_up_at: nowIso }))) continue

    tally.promoted += 1
    promotedIds.add(opportunity.id)

    await admin.from('activities').insert({
      org_id: orgId,
      opportunity_id: opportunity.id,
      lead_id: opportunity.lead_id,
      user_id: null,
      type: 'status_change',
      body: `${opportunity.outcomeLabel} automatically moved to inside sales after ${opportunity.handoffDelayDays} days.`,
    })

    const customer = Array.isArray(opportunity.leads) ? opportunity.leads[0] : opportunity.leads
    const customerName = customer?.homeowner_name || 'Customer'
    const customerAddress = customer?.address_text || ''
    const customerPhone = customer?.phone || ''

    const insideSalesRecipients = staff.filter((candidate: any) => {
      const customRole = Array.isArray(candidate.custom_roles)
        ? candidate.custom_roles[0]
        : candidate.custom_roles

      return isInsideSalesRoleLike({
        role: candidate.role,
        customRoleName: customRole?.name || null,
        customRoleDisplayName: customRole?.display_name || null,
      })
    })

    if (insideSalesRecipients.length > 0) {
      await admin.from('notifications').insert(
        insideSalesRecipients.map((recipient: any) => ({
          org_id: orgId,
          recipient_user_id: recipient.id,
          actor_user_id: null,
          type: 'inside_sales_follow_up',
          title: `Inside Sales Follow-Up: ${customerName}`,
          body: [
            `Customer: ${customerName}`,
            customerAddress ? `Address: ${customerAddress}` : null,
            customerPhone ? `Phone: ${customerPhone}` : null,
            `Reason: ${opportunity.outcomeLabel} aged into inside sales after ${opportunity.handoffDelayDays} days`,
          ]
            .filter(Boolean)
            .join('\n'),
          data: {
            opportunity_id: opportunity.id,
            lead_id: opportunity.lead_id,
            queue_type: normalizeInspectionOutcomeId(opportunity.inspection_outcome) || 'inspection_follow_up',
            pipeline_stage: HANDOFF_INSIDE_SALES_PIPELINE_PREFIX,
            automated: true,
          },
        }))
      )
    }
  }

  // Auto-retire (`shouldAutoRetire`): 6+ unanswered tries, 7+ quiet days, no follow-up date that still counts, no visit booked. Nothing is sent to anyone:
  // one stage change and one history line. The deal stays open and its page has "Put back on the list".
  if (toRetire.length > 0) {
    const RETIRED_STAGE_BY_KIND: Record<string, string> = {
      didnt_sit: `${DIDNT_SIT_PIPELINE_PREFIX}_unresponsive`,
      handoff: `${HANDOFF_INSIDE_SALES_PIPELINE_PREFIX}_unresponsive`,
      knockback: `${KNOCKBACK_PIPELINE_PREFIX}_unresponsive`,
      storm: `${STORM_PIPELINE_PREFIX}_unresponsive`,
    }

    for (const { opportunity, tries, after } of toRetire) {
      if (promotedIds.has(opportunity.id) || visitHolds.has(opportunity.id)) continue

      const retiredStage = RETIRED_STAGE_BY_KIND[opportunity.followUpKind]
      if (!retiredStage) continue

      if (outOfTime()) return
      // Again, just before the move, as above: booking a visit need not change the deal itself.
      if ((await waitingForVisit([opportunity], weekAgo)).size > 0) continue
      if (!(await moveIfUnchanged(opportunity, { pipeline_stage: retiredStage, follow_up_at: null }))) continue

      tally.retired += 1
      await admin.from('activities').insert({
        org_id: orgId,
        opportunity_id: opportunity.id,
        lead_id: opportunity.lead_id,
        user_id: null,
        type: 'status_change',
        body: retiredLine(tries, opportunity.follow_up_at ?? null, Date.now(), after),
      })
    }
  }
}

export async function GET(request: NextRequest) {
  const authFailure = verifyCronSecret(request, 'promote-insurance-follow-ups')
  if (authFailure) return authFailure

  const admin = createServiceClient()
  const nowIso = new Date().toISOString()
  const stopAt = Date.now() + BUDGET_MS
  let stoppedEarly = false
  const outOfTime = () => (stoppedEarly ||= Date.now() >= stopAt)

  try {
    // Only companies a background job may run for (lib/cron-orgs: active users, inside the deployment fence).
    const orgs = await loadCronOrgs(admin)
    const tally = { promoted: 0, retired: 0 }
    const failedOrgs: string[] = []
    for (const org of orgs) {
      if (outOfTime()) break
      // Companies with Insurance switched off (Settings → Features) get no insurance follow-up promotion or
      // auto-retire. The one feature reader (switch AND plan entitlement), one small read per company.
      const { features, entitled } = await loadOrgFeaturesAndProfile(admin, org.id)
      if (!features.insurance) {
        if (!entitled) failedOrgs.push(org.id) // the plan could not be read: say so, never skip quietly
        continue
      }
      try {
        await promoteForOrg(admin, org.id, org.settings, nowIso, tally, outOfTime)
      } catch (err) {
        // One company's failure must not stop the others.
        failedOrgs.push(org.id)
        console.error('promote-insurance-follow-ups: org failed', org.id, err)
      }
    }

    console.log(`promote-insurance-follow-ups: promoted ${tally.promoted}, retired ${tally.retired}${stoppedEarly ? ', stopped at the time limit; the next run goes on' : ''}`)
    return NextResponse.json({ orgs: orgs.length, ...tally, failedOrgs, ...(stoppedEarly ? { stoppedEarly } : {}) }, { status: failedOrgs.length ? 500 : 200 })
  } catch (err) {
    console.error('promote-insurance-follow-ups: unexpected error', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
