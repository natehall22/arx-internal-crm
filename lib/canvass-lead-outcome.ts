import type { SupabaseClient } from '@supabase/supabase-js'
import { inspectionOutcomeDisplayLabel, type InspectionOutcomeConfigRow } from '@/lib/inspection-outcomes'
import {
  mapLatestInspectionByLeadId,
  mapLatestInspectionByOpportunityId,
  mergeEffectiveInspectionFields,
  type OpportunityRowForInspectionMerge,
} from '@/lib/effective-inspection-state'
import { resolveCloseOutcomeLabel, type CloseOutcomeConfigRow } from '@/lib/close-outcomes'

/**
 * What a rep knocking a door sees at a glance: the latest appointment outcome for a lead.
 * Additive and nullable on the canvass pin detail (`POST /api/canvass/leads/viewport`), read by the iPhone app and the web canvass modal.
 * Labels and dates only: never notes, setter feedback or money. Callers pass leads they were already allowed to load; every query is org-scoped.
 */
export type CanvassLeadOutcome = {
  /** Human label for the latest inspection (or first-visit) outcome, or null. */
  inspection_outcome_label: string | null
  inspection_outcome_at: string | null
  inspection_outcome_by: string | null
  /** Latest close-appointment outcome, or null. */
  close_outcome_label: string | null
  close_outcome_at: string | null
  /** Company time zone the dates above are shown in. */
  outcome_time_zone: string | null
}

const EMPTY: CanvassLeadOutcome = {
  inspection_outcome_label: null,
  inspection_outcome_at: null,
  inspection_outcome_by: null,
  close_outcome_label: null,
  close_outcome_at: null,
  outcome_time_zone: null,
}

type OutcomeSettings = {
  inspection_outcomes?: InspectionOutcomeConfigRow[] | null
  close_outcomes?: CloseOutcomeConfigRow[] | null
}

export async function loadCanvassLeadOutcomes(
  admin: SupabaseClient,
  orgId: string,
  leadIds: string[],
  settings: OutcomeSettings | null | undefined,
  /** The company's industry-profile outcome wording by id (`profile.outcomeText`). */
  profileText: Record<string, { label?: string } | undefined> = {},
  timeZone: string | null = null
): Promise<Map<string, CanvassLeadOutcome>> {
  const out = new Map<string, CanvassLeadOutcome>()
  const ids = Array.from(new Set(leadIds.filter(Boolean)))
  if (ids.length === 0) return out

  try {
    // Per-lead reads (<= 50 leads per call) so one busy lead can't starve the others of rows.
    const perLead = await Promise.all(
      ids.map((leadId) =>
        admin
          .from('inspection_status_updates')
          .select('lead_id, opportunity_id, outcome, notes, created_at, closer:users!inspection_status_updates_closer_user_id_fkey(full_name)')
          .eq('org_id', orgId)
          .eq('lead_id', leadId)
          .order('created_at', { ascending: false })
          .limit(10)
      )
    )
    const updates = perLead.flatMap((r) => (r.data ?? []) as any[])
    const { data: opps } = await admin
      .from('opportunities')
      .select('id, lead_id, inspection_outcome, inspection_outcome_at, inspection_notes, updated_at, created_at')
      .eq('org_id', orgId)
      .in('lead_id', ids)

    // The ONE inspection rule (lib/effective-inspection-state.ts): newest of the status updates and the opportunity's own columns.
    const byOpp = mapLatestInspectionByOpportunityId(updates)
    const byLead = mapLatestInspectionByLeadId(updates)
    const closerByStamp = new Map<string, string | null>()
    for (const u of updates) {
      const c = Array.isArray(u.closer) ? u.closer[0] : u.closer
      closerByStamp.set(`${u.lead_id}|${u.created_at}`, c?.full_name ?? null)
    }
    const oppRows = (opps ?? []) as Array<OpportunityRowForInspectionMerge & { lead_id: string | null }>
    const leadsWithOpp = new Set<string>()
    const effective = new Map<string, { outcome: string; at: string | null }>()
    const consider = (leadId: string, outcome: string | null, at: string | null) => {
      if (!outcome) return
      const cur = effective.get(leadId)
      const t = at ? Date.parse(at) : 0
      if (!cur || t > (cur.at ? Date.parse(cur.at) : 0)) effective.set(leadId, { outcome, at })
    }
    for (const o of oppRows) {
      if (!o.lead_id) continue
      leadsWithOpp.add(o.lead_id)
      const m = mergeEffectiveInspectionFields(o, byOpp, byLead)
      consider(o.lead_id, m.inspection_outcome, m.inspection_outcome_at)
    }
    // Leads with no opportunity yet: their latest status update alone.
    for (const leadId of ids) {
      if (leadsWithOpp.has(leadId)) continue
      const c = byLead.get(leadId)
      if (c) consider(leadId, c.outcome, c.created_at)
    }
    for (const [leadId, e] of Array.from(effective.entries())) {
      out.set(leadId, {
        ...EMPTY,
        inspection_outcome_label: inspectionOutcomeDisplayLabel(settings?.inspection_outcomes, e.outcome, profileText[e.outcome]?.label),
        inspection_outcome_at: e.at,
        inspection_outcome_by: e.at ? closerByStamp.get(`${leadId}|${e.at}`) ?? null : null,
      })
    }

    const oppToLead = new Map<string, string>()
    for (const o of oppRows) if (o.lead_id) oppToLead.set(o.id, o.lead_id)
    if (oppToLead.size > 0) {
      const { data: closes } = await admin
        .from('close_appointments')
        .select('opportunity_id, outcome, outcome_submitted_at')
        .eq('org_id', orgId)
        .in('opportunity_id', Array.from(oppToLead.keys()))
        .not('outcome', 'is', null)
        .order('outcome_submitted_at', { ascending: false, nullsFirst: false })
      for (const c of (closes ?? []) as Array<{ opportunity_id: string; outcome: string | null; outcome_submitted_at: string | null }>) {
        const leadId = oppToLead.get(c.opportunity_id)
        if (!leadId || !c.outcome || out.get(leadId)?.close_outcome_label) continue
        out.set(leadId, {
          ...EMPTY,
          ...out.get(leadId),
          close_outcome_label: resolveCloseOutcomeLabel(c.outcome, settings?.close_outcomes),
          close_outcome_at: c.outcome_submitted_at,
        })
      }
    }
  } catch (e) {
    // The pin sheet must still open without the outcome line.
    console.error('canvass lead outcomes', e)
  }
  for (const [k, v] of Array.from(out.entries())) out.set(k, { ...v, outcome_time_zone: timeZone })
  return out
}
