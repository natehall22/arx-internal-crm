import type { SupabaseClient } from '@supabase/supabase-js'

export async function loadBuilderMeasurement(
  adminClient: SupabaseClient,
  orgId: string,
  measurementId: string | null,
  opportunityId: string | null
) {
  if (measurementId) {
    const { data: measurement } = await adminClient
      .from('roof_measurements')
      .select('*')
      .eq('id', measurementId)
      .eq('org_id', orgId)
      .maybeSingle()

    if (measurement) return measurement
  }

  if (opportunityId) {
    const { data: measurement } = await adminClient
      .from('roof_measurements')
      .select('*')
      .eq('opportunity_id', opportunityId)
      .eq('org_id', orgId)
      .eq('status', 'completed')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    if (measurement) return measurement
  }

  return null
}

type MeasurementRow = Record<string, any> & { id: string; total_squares?: number | null; created_at?: string | null }

/** Newest completed measurement on the deal (same rule as the fallback above). */
async function newestCompleted(adminClient: SupabaseClient, orgId: string, opportunityId: string | null): Promise<MeasurementRow | null> {
  if (!opportunityId) return null
  const { data } = await adminClient
    .from('roof_measurements')
    .select('*')
    .eq('opportunity_id', opportunityId)
    .eq('org_id', orgId)
    .eq('status', 'completed')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  return (data as MeasurementRow | null) ?? null
}

/** A measurement by id, this company's and on this deal (or on no deal). */
async function ownMeasurement(adminClient: SupabaseClient, orgId: string, id: string, opportunityId: string | null): Promise<MeasurementRow | null> {
  const { data } = await adminClient.from('roof_measurements').select('*').eq('id', id).eq('org_id', orgId).maybeSingle()
  const row = (data as MeasurementRow | null) ?? null
  if (!row) return null
  if (row.opportunity_id && opportunityId && row.opportunity_id !== opportunityId) return null
  return row
}

/**
 * The drawing an EXISTING quote was built from, so the builder shows one drawing (banner, "Based on", cap bundles) and
 * never quietly re-bases on a newer one (review 2026-12-02). Order: the quote's own `roof_measurement_id`; else the
 * link's `measurement_id`; else (older quotes, no link stored) the newest completed measurement on the deal whose squares
 * equal the quote's saved squares; else, for a quote saved without squares, the newest completed one (the old behaviour).
 * `newer` = the newest completed measurement on the deal when it is not that drawing and is newer: the builder offers it
 * ("Newer measurement — use it"); nothing changes until the rep taps it.
 */
export async function loadQuoteMeasurements(
  adminClient: SupabaseClient,
  orgId: string,
  input: { proposal: Record<string, unknown>; measurementId: string | null; opportunityId: string | null }
): Promise<{ measurement: MeasurementRow | null; newer: MeasurementRow | null }> {
  const { proposal, measurementId, opportunityId } = input
  const newest = await newestCompleted(adminClient, orgId, opportunityId)
  let own: MeasurementRow | null = null
  const linkedId = typeof proposal.roof_measurement_id === 'string' ? proposal.roof_measurement_id : measurementId
  if (linkedId) own = await ownMeasurement(adminClient, orgId, linkedId, opportunityId)
  const saved = Number(proposal.measured_squares)
  const hasSaved = proposal.measured_squares != null && Number.isFinite(saved) && saved > 0
  if (!own && hasSaved && opportunityId) {
    const { data } = await adminClient
      .from('roof_measurements')
      .select('*')
      .eq('opportunity_id', opportunityId)
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
      .limit(50)
    own = ((data as MeasurementRow[] | null) ?? []).find((m) => Math.abs(Number(m.total_squares) - saved) < 0.01) ?? null
  }
  if (!own && !hasSaved) own = newest
  const newer =
    newest && newest.id !== own?.id && (!own || String(newest.created_at ?? '') > String(own.created_at ?? '')) ? newest : null
  return { measurement: own, newer }
}
