import type { SupabaseClient } from '@supabase/supabase-js'
import { inspectionOutcomeDisplayLabel, type InspectionOutcomeConfigRow } from '@/lib/inspection-outcomes'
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
}

const EMPTY: CanvassLeadOutcome = {
  inspection_outcome_label: null,
  inspection_outcome_at: null,
  inspection_outcome_by: null,
  close_outcome_label: null,
  close_outcome_at: null,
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
  profileText: Record<string, { label?: string } | undefined> = {}
): Promise<Map<string, CanvassLeadOutcome>> {
  const out = new Map<string, CanvassLeadOutcome>()
  const ids = Array.from(new Set(leadIds.filter(Boolean)))
  if (ids.length === 0) return out

  try {
    const [{ data: updates }, { data: opps }] = await Promise.all([
      admin
        .from('inspection_status_updates')
        .select('lead_id, outcome, created_at, closer:users!inspection_status_updates_closer_user_id_fkey(full_name)')
        .eq('org_id', orgId)
        .in('lead_id', ids)
        .order('created_at', { ascending: false })
        .limit(ids.length * 5),
      admin.from('opportunities').select('id, lead_id').eq('org_id', orgId).in('lead_id', ids),
    ])

    for (const row of (updates ?? []) as Array<{ lead_id: string | null; outcome: string | null; created_at: string; closer?: { full_name?: string | null } | { full_name?: string | null }[] | null }>) {
      if (!row.lead_id || !row.outcome || out.get(row.lead_id)?.inspection_outcome_label) continue
      const closer = Array.isArray(row.closer) ? row.closer[0] : row.closer
      out.set(row.lead_id, {
        ...EMPTY,
        ...out.get(row.lead_id),
        inspection_outcome_label: inspectionOutcomeDisplayLabel(settings?.inspection_outcomes, row.outcome, profileText[row.outcome]?.label),
        inspection_outcome_at: row.created_at,
        inspection_outcome_by: closer?.full_name ?? null,
      })
    }

    const oppToLead = new Map<string, string>()
    for (const o of (opps ?? []) as Array<{ id: string; lead_id: string | null }>) if (o.lead_id) oppToLead.set(o.id, o.lead_id)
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
  return out
}
