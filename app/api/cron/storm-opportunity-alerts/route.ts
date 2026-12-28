import { NextRequest, NextResponse } from 'next/server'
import { orgFeatureChecker } from '@/lib/org-features-server'
import { getRecentStormReportsInBbox } from '@/lib/roofradar-open-data'
import { createServiceClient } from '@/lib/supabase/service'
import { isInsideSalesRoleLike } from '@/lib/inside-sales-follow-up'
import { footprintFromEnv } from '@/lib/weather-footprint'
import {
  buildStormActivityNote,
  buildStormCustomerNote,
  buildStormNotificationBody,
  buildStormNotificationTitle,
  filterStormReportsForAlerts,
  filterStormSwathsForAlerts,
  isStormCustomer,
  isStormOpportunityEligible,
  isOnUnresolvedStormPipelineStage,
  matchStormReportsToOpportunity,
  resolveOpportunityCoordinates,
  shouldSkipStormAlertEntirely,
  shouldSkipStormRouting,
  stormOpportunityAlertsEnabled,
  stormPipelineStageForRouting,
  STORM_IEM_FETCH_WINDOW_DAYS,
  STORM_ALERT_LOOKBACK_ET_DAYS,
  type StormMatchResult,
  type StormOpportunityCandidate,
  type StormSwathCandidate,
} from '@/lib/storm-opportunity-alerts'
import { verifyCronSecret } from '@/lib/cron-auth'
import { loadCronOrgIds } from '@/lib/cron-orgs'

export const dynamic = 'force-dynamic'
export const maxDuration = 60


type AppointmentRow = {
  opportunity_id: string
  appointment_type: string
  status: string
  scheduled_for: string
}

const QUERY_PAGE_SIZE = 1000
const OPPORTUNITY_ID_BATCH_SIZE = 200

async function loadStormOpportunityCandidates(admin: any): Promise<any[]> {
  const rows: any[] = []

  for (let from = 0; ; from += QUERY_PAGE_SIZE) {
    const { data, error } = await admin
      .from('opportunities')
      .select(
        'id, org_id, lead_id, status, lat, lng, pipeline_stage, assigned_user_id, address_text, leads(homeowner_name, phone, lat, lng, installation_agreement_signed_at)'
      )
      .order('id', { ascending: true })
      .range(from, from + QUERY_PAGE_SIZE - 1)

    if (error) throw new Error(`Opportunity fetch failed: ${error.message}`)
    const page = data || []
    rows.push(...page)
    if (page.length < QUERY_PAGE_SIZE) break
  }

  return rows
}

async function loadAppointmentsByOpportunityId(
  admin: any,
  opportunityIds: string[]
): Promise<Map<string, AppointmentRow[]>> {
  const appointmentsByOpportunityId = new Map<string, AppointmentRow[]>()

  for (let batchStart = 0; batchStart < opportunityIds.length; batchStart += OPPORTUNITY_ID_BATCH_SIZE) {
    const batchIds = opportunityIds.slice(batchStart, batchStart + OPPORTUNITY_ID_BATCH_SIZE)

    for (let from = 0; ; from += QUERY_PAGE_SIZE) {
      const { data, error } = await admin
        .from('scheduled_appointments')
        .select('opportunity_id, appointment_type, status, scheduled_for')
        .in('opportunity_id', batchIds)
        .in('appointment_type', ['inspection', 'close'])
        .order('id', { ascending: true })
        .range(from, from + QUERY_PAGE_SIZE - 1)

      if (error) throw new Error(`Appointment fetch failed: ${error.message}`)
      const page = (data || []) as AppointmentRow[]

      for (const row of page) {
        if (!row.opportunity_id) continue
        const current = appointmentsByOpportunityId.get(row.opportunity_id) || []
        current.push(row)
        appointmentsByOpportunityId.set(row.opportunity_id, current)
      }

      if (page.length < QUERY_PAGE_SIZE) break
    }
  }

  return appointmentsByOpportunityId
}

/**
 * Recent MRMS swath polygons. Scoped to the alert lookback (+1 day of slack for
 * ingest lag / ET-vs-UTC date edges) so we never pull the full 2-year overlay
 * archive into memory just to throw it away in the recency filter.
 */
async function loadRecentStormSwaths(admin: any): Promise<StormSwathCandidate[]> {
  const cutoff = new Date(Date.now() - (STORM_ALERT_LOOKBACK_ET_DAYS + 1) * 86400000)
    .toISOString()
    .slice(0, 10)

  const { data, error } = await admin
    .from('weather_swaths')
    .select('event_date, layer, magnitude, geometry')
    .gte('event_date', cutoff)
    .order('event_date', { ascending: false })
    .limit(2000)

  if (error) {
    console.error('storm-opportunity-alerts: swath fetch failed', error)
    return []
  }

  return (data || [])
    .filter((row: any) => row.layer === 'hail' || row.layer === 'wind')
    .map((row: any) => ({
      event_date: row.event_date,
      layer: row.layer as 'hail' | 'wind',
      magnitude: Number(row.magnitude),
      geometry: row.geometry,
    }))
    .filter((row: StormSwathCandidate) => Number.isFinite(row.magnitude) && row.geometry)
}

export async function GET(request: NextRequest) {
  const authFailure = verifyCronSecret(request, 'storm-opportunity-alerts')
  if (authFailure) return authFailure

  if (!stormOpportunityAlertsEnabled()) {
    return NextResponse.json({ ok: true, skipped: true, reason: 'STORM_OPPORTUNITY_ALERTS_ENABLED off' })
  }

  const admin = createServiceClient()
  const now = new Date()
  const nowIso = now.toISOString()
  const footprint = footprintFromEnv()

  try {
    const [hailRaw, windRaw, swathRaw] = await Promise.all([
      getRecentStormReportsInBbox(footprint, 'hail', STORM_IEM_FETCH_WINDOW_DAYS),
      getRecentStormReportsInBbox(footprint, 'wind', STORM_IEM_FETCH_WINDOW_DAYS),
      loadRecentStormSwaths(admin),
    ])
    const hailReports = filterStormReportsForAlerts(hailRaw, 'hail', now)
    const windReports = filterStormReportsForAlerts(windRaw, 'wind', now)
    const swaths = filterStormSwathsForAlerts(swathRaw, now)

    // Only companies a background job may run for (lib/cron-orgs: active users, inside the deployment fence).
    // Every write below carries the deal's own org_id.
    const cronOrgIds = await loadCronOrgIds(admin)
    const rawOpportunities = (await loadStormOpportunityCandidates(admin)).filter((row: any) => cronOrgIds.has(row.org_id))
    const opportunityIds = rawOpportunities.map((row: any) => row.id)
    const appointmentsByOpportunityId = await loadAppointmentsByOpportunityId(admin, opportunityIds)

    const insideSalesUsersByOrgId = new Map<string, any[]>()
    const matches: StormMatchResult[] = []
    // Companies with Storm alerts switched off (Settings → Features) get no alerts, notes or routing.
    const planUnread = new Set<string>() // skipped only because the plan could not be read: the run ends as failed
    const stormAlertsOn = orgFeatureChecker('stormAlerts', planUnread)

    for (const raw of rawOpportunities) {
      if (!(await stormAlertsOn(raw.org_id))) continue
      const lead = Array.isArray(raw.leads) ? raw.leads[0] : raw.leads
      const candidate: StormOpportunityCandidate = {
        id: raw.id,
        org_id: raw.org_id,
        lead_id: raw.lead_id,
        status: raw.status,
        lat: raw.lat == null ? null : Number(raw.lat),
        lng: raw.lng == null ? null : Number(raw.lng),
        pipeline_stage: raw.pipeline_stage,
        assigned_user_id: raw.assigned_user_id,
        installation_agreement_signed_at: lead?.installation_agreement_signed_at ?? null,
        address_text: raw.address_text,
        homeowner_name: lead?.homeowner_name ?? null,
        phone: lead?.phone ?? null,
      }

      const coords = resolveOpportunityCoordinates(candidate, lead)
      if (!coords) continue

      const appointments = appointmentsByOpportunityId.get(raw.id) || []
      if (!isStormOpportunityEligible(candidate, coords, footprint, appointments)) continue

      matches.push(
        ...matchStormReportsToOpportunity(candidate, coords, hailReports, windReports, swaths)
      )
    }

    let inserted = 0
    let routed = 0
    let notedOnly = 0
    let customers = 0
    let skippedCloserMidDeal = 0
    const routedOpportunityIds = new Set<string>()
    const notifiedOpportunityIds = new Set<string>()

    const markAlertRouted = async (alertId: string, opportunityId: string): Promise<boolean> => {
      const { error: markRoutedError } = await admin
        .from('storm_opportunity_alerts')
        .update({ routed: true })
        .eq('id', alertId)

      if (markRoutedError) {
        console.error(
          'storm-opportunity-alerts: mark routed error',
          opportunityId,
          alertId,
          markRoutedError
        )
        return false
      }
      return true
    }

    for (const match of matches) {
      const appointments = appointmentsByOpportunityId.get(match.opportunity.id) || []
      // A close on the calendar hides open deals (the closer has it), never a sold customer.
      if (!isStormCustomer(match.opportunity.status) && shouldSkipStormAlertEntirely(match.opportunity, appointments, now)) {
        skippedCloserMidDeal += 1
        continue
      }

      let alertId: string | null = null
      let isNewAlert = false
      let alertWasRouted = false
      let processedAt: string | null = null

      const { data: insertedRow, error: insertError } = await admin
        .from('storm_opportunity_alerts')
        .insert({
          org_id: match.opportunity.org_id,
          opportunity_id: match.opportunity.id,
          event_date: match.eventDate,
          layer: match.layer,
          magnitude: match.magnitude,
          damage: match.damage,
          storm_lat: match.stormLat,
          storm_lng: match.stormLng,
          distance_miles: match.distanceMiles,
          match_source: match.source,
          routed: false,
        })
        .select('id, routed, processed_at')
        .maybeSingle()

      if (insertError) {
        if (insertError.code !== '23505') {
          console.error('storm-opportunity-alerts: insert error', match.opportunity.id, insertError)
          continue
        }

        const { data: existingRow, error: existingError } = await admin
          .from('storm_opportunity_alerts')
          .select('id, routed, processed_at')
          .eq('org_id', match.opportunity.org_id)
          .eq('opportunity_id', match.opportunity.id)
          .eq('event_date', match.eventDate)
          .eq('layer', match.layer)
          .maybeSingle()

        if (existingError || !existingRow?.id) {
          console.error('storm-opportunity-alerts: dedupe fetch error', match.opportunity.id, existingError)
          continue
        }

        alertId = existingRow.id
        alertWasRouted = existingRow.routed === true
        processedAt = existingRow.processed_at || null
      } else if (insertedRow?.id) {
        alertId = insertedRow.id
        alertWasRouted = insertedRow.routed === true
        processedAt = insertedRow.processed_at || null
        isNewAlert = true
        inserted += 1
      } else {
        continue
      }

      if (!alertId) continue

      const customerName = match.opportunity.homeowner_name || 'Customer'
      // Sold customers are listed and noted, never routed: no stage change, no reassignment, no inside-sales ping.
      const isCustomer = isStormCustomer(match.opportunity.status)
      const skipRouting = isCustomer || shouldSkipStormRouting(match.opportunity.pipeline_stage, appointments, now)
      let didRoute = alertWasRouted

      if (!skipRouting && !didRoute) {
        const alreadyOnStormStage = isOnUnresolvedStormPipelineStage(match.opportunity.pipeline_stage)
        const alreadyRoutedThisRun = routedOpportunityIds.has(match.opportunity.id)

        if (alreadyOnStormStage || alreadyRoutedThisRun) {
          didRoute = await markAlertRouted(alertId, match.opportunity.id)
        } else {
          const updatePayload: Record<string, unknown> = {
            pipeline_stage: stormPipelineStageForRouting(),
            assigned_user_id: null,
            follow_up_at: nowIso,
          }
          if (String(match.opportunity.status || '').trim().toLowerCase() === 'lost') {
            updatePayload.status = 'open'
          }

          const { data: updated, error: updateError } = await admin
            .from('opportunities')
            .update(updatePayload)
            .eq('id', match.opportunity.id)
            .eq('org_id', match.opportunity.org_id)
            // Won-race guard: never clobber an opp that sold between fetch and write.
            .neq('status', 'won')
            .in('status', ['open', 'in_progress', 'lost'])
            .select('id')
            .maybeSingle()

          if (updateError) {
            console.error('storm-opportunity-alerts: route error', match.opportunity.id, updateError)
          } else if (updated?.id) {
            routedOpportunityIds.add(match.opportunity.id)
            routed += 1
            didRoute = await markAlertRouted(alertId, match.opportunity.id)
          }
        }
      } else if (isNewAlert) {
        if (isCustomer) customers += 1
        else notedOnly += 1
      }

      // Only note/notify when we routed successfully or intentionally skipped routing
      // (mid-deal / rep grace / already on another IS queue). Failed route leaves routed=false for retry.
      const allowSideEffects = skipRouting || didRoute

      if (!processedAt && allowSideEffects) {
        // A customer's note is a system note for the sales side: a status_change would read as progress on their job
        // (job catch-up counts status changes as movement) and the sales copy ("free inspection") doesn't fit a sold roof.
        const { error: activityError } = await admin.from('activities').insert({
          org_id: match.opportunity.org_id,
          opportunity_id: match.opportunity.id,
          lead_id: match.opportunity.lead_id,
          user_id: null,
          ...(isCustomer
            ? { type: 'note', origin: 'system', audience: 'sales', body: buildStormCustomerNote(match) }
            : { type: 'status_change', body: buildStormActivityNote(match) }),
        })

        let notificationError: unknown = null
        if (!activityError && !isCustomer && !notifiedOpportunityIds.has(match.opportunity.id)) {
          let insideSalesUsers = insideSalesUsersByOrgId.get(match.opportunity.org_id)
          if (insideSalesUsers === undefined) {
            const { data: fetchedInsideSalesUsers, error: usersError } = await admin
              .from('users')
              .select('id, role, active, custom_roles(name, display_name)')
              .eq('org_id', match.opportunity.org_id)
              .eq('active', true)
            notificationError = usersError
            insideSalesUsers = fetchedInsideSalesUsers || []
            if (!usersError) {
              insideSalesUsersByOrgId.set(match.opportunity.org_id, insideSalesUsers)
            }
          }

          const recipients = (insideSalesUsers || []).filter((candidate: any) => {
            const customRole = Array.isArray(candidate.custom_roles)
              ? candidate.custom_roles[0]
              : candidate.custom_roles
            return isInsideSalesRoleLike({
              role: candidate.role,
              customRoleName: customRole?.name || null,
              customRoleDisplayName: customRole?.display_name || null,
            })
          })

          if (!notificationError && recipients.length > 0) {
            const { error } = await admin.from('notifications').insert(
              recipients.map((recipient: any) => ({
                org_id: match.opportunity.org_id,
                recipient_user_id: recipient.id,
                actor_user_id: null,
                type: 'inside_sales_follow_up',
                title: buildStormNotificationTitle(customerName),
                body: buildStormNotificationBody(match, customerName),
                data: {
                  opportunity_id: match.opportunity.id,
                  lead_id: match.opportunity.lead_id,
                  queue_type: didRoute ? 'storm_follow_up' : 'storm_note',
                  pipeline_stage: didRoute
                    ? stormPipelineStageForRouting()
                    : match.opportunity.pipeline_stage,
                  automated: true,
                  storm_layer: match.layer,
                  storm_event_date: match.eventDate,
                },
              }))
            )
            notificationError = error
          }

          if (!notificationError) {
            notifiedOpportunityIds.add(match.opportunity.id)
          }
        }

        if (activityError || notificationError) {
          console.error('storm-opportunity-alerts: side effects failed', match.opportunity.id, {
            activityError,
            notificationError,
          })
        } else {
          const { error: processedError } = await admin
            .from('storm_opportunity_alerts')
            .update({ processed_at: nowIso })
            .eq('id', alertId)

          if (processedError) {
            console.error('storm-opportunity-alerts: mark processed error', match.opportunity.id, processedError)
          }
        }
      }
    }

    console.log(
      `storm-opportunity-alerts: inserted ${inserted}, routed ${routed}, noted ${notedOnly}, customers ${customers}, skippedCloserMidDeal ${skippedCloserMidDeal}`
    )

    return NextResponse.json({
      ok: planUnread.size === 0,
      hailReports: hailReports.length,
      windReports: windReports.length,
      matches: matches.length,
      inserted,
      routed,
      notedOnly,
      customers,
      skippedCloserMidDeal,
    }, { status: planUnread.size ? 500 : 200 })
  } catch (err) {
    console.error('storm-opportunity-alerts: unexpected error', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
