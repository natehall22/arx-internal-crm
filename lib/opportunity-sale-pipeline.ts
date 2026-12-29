import type { SupabaseClient } from '@supabase/supabase-js'
import { soldDealPin } from '@/lib/deal-own-pin'
import { derivedUuid } from '@/lib/derived-uuid'
import { loadOrgProfile, t } from '@/lib/org-profile'

/**
 * Business rule: a `customers` row exists only after a **signed contract**.
 * Inspection "sale" / won opportunity is still lead + opportunity until then.
 */

/** Align with inspection-outcomes id normalization. */
export function normalizeOutcomeId(outcome: string | null | undefined): string {
  return String(outcome || '')
    .trim()
    .toLowerCase()
    .replace(/-/g, '_')
}

/**
 * True when this outcome is the "Sale" path (won → project + production job; no customer row yet).
 * Supports org-custom outcome rows that keep label "Sale" with a non-canonical id.
 */
export function isSaleOutcome(
  outcome: string,
  outcomeConfig?: { id?: string; label?: string } | null
): boolean {
  if (normalizeOutcomeId(outcome) === 'sale') return true
  if (outcomeConfig && normalizeOutcomeId(String(outcomeConfig.id || '')) === 'sale') return true
  if (outcomeConfig?.label?.trim().toLowerCase() === 'sale') return true
  return false
}

export type SalePipelineResult = {
  /** Only set if already linked (e.g. after a signed contract); never created here. */
  customer_id: string | null
  project_id: string | null
  production_job_id: string | null
}

/**
 * After an inspection is marked Sale (opportunity status won), ensure:
 * project(opportunity_id) — without creating a `customers` row or production job.
 * Customer records are created when a contract is signed (`/api/contracts/sign`).
 * Jobs should not exist before a signed Installation Agreement.
 * Idempotent: skips steps when rows already exist.
 */
export async function materializeSaleFromInspectionOutcome(
  supabase: SupabaseClient,
  orgId: string,
  actingUserId: string,
  options: {
    outcome: string
    outcomeConfig?: { id?: string; label?: string } | null
    opportunityId: string | null
    leadId: string | null
    lead: {
      id: string
      homeowner_name?: string | null
      phone?: string | null
      email?: string | null
      address_text?: string | null
      customer_id?: string | null
    } | null
  }
): Promise<SalePipelineResult> {
  const empty: SalePipelineResult = { customer_id: null, project_id: null, production_job_id: null }

  if (!isSaleOutcome(options.outcome, options.outcomeConfig)) return empty
  if (!options.opportunityId || !options.leadId || !options.lead) return empty

  const { data: opp, error: oppErr } = await supabase
    .from('opportunities')
    .select(
      'id, owner_user_id, project_type, address_text, lat, lng, roof_squares, customer_id, status, job_source, insurance_stage'
    )
    .eq('id', options.opportunityId)
    .eq('org_id', orgId)
    .single()

  if (oppErr || !opp) {
    console.error('materializeSaleFromInspectionOutcome: opportunity load', oppErr)
    return empty
  }

  if (opp.status !== 'won') return empty

  /** Carry through only if a contract already created a customer; do not create or assign here. */
  const customerId = opp.customer_id || options.lead.customer_id || null

  const { data: existingProject } = await supabase
    .from('projects')
    .select('id')
    .eq('org_id', orgId)
    .eq('opportunity_id', opp.id)
    .maybeSingle()

  let projectId: string | null = existingProject?.id ?? null

  if (!projectId) {
    // Crews, permits and materials go to this address: the deal's own, the lead's only when the deal has none.
    const address = opp.address_text?.trim() || options.lead.address_text?.trim() || null
    const { data: leadPin } = await supabase
      .from('leads')
      .select('address_text, lat, lng')
      .eq('id', options.leadId)
      .eq('org_id', orgId)
      .maybeSingle()
    const pin = await soldDealPin(opp, leadPin)
    const { data: project, error: projErr } = await supabase
      .from('projects')
      .insert({
        // The id comes from the deal: two answers at once make one project.
        id: derivedUuid(`sale-project:${opp.id}`),
        org_id: orgId,
        opportunity_id: opp.id,
        lead_id: options.leadId,
        customer_id: customerId,
        owner_user_id: opp.owner_user_id || actingUserId,
        status: 'in_progress',
        project_type: (opp.project_type as 'roofing' | 'siding' | 'windows' | 'mixed' | 'other') || 'roofing',
        address_text: address,
        lat: pin?.lat ?? null,
        lng: pin?.lng ?? null,
        roof_squares: opp.roof_squares,
        notes: 'Project created from inspection sale (won opportunity).',
      })
      .select('id')
      .single()

    if (projErr && projErr.code !== '23505') {
      console.error('materializeSaleFromInspectionOutcome: project insert', projErr)
      return { customer_id: customerId, project_id: null, production_job_id: null }
    }
    projectId = project?.id ?? derivedUuid(`sale-project:${opp.id}`)
  }

  if (!projectId) {
    return { customer_id: customerId, project_id: null, production_job_id: null }
  }

  const { data: existingJob } = await supabase
    .from('production_jobs')
    .select('id')
    .eq('project_id', projectId)
    .maybeSingle()

  if (existingJob?.id) {
    return {
      customer_id: customerId,
      project_id: projectId,
      production_job_id: existingJob.id,
    }
  }

  // Once per project, however often the answer is sent (the id is the project's).
  await supabase.from('activities').insert({
    id: derivedUuid(`sale-project-line:${projectId}`),
    org_id: orgId,
    project_id: projectId,
    opportunity_id: opp.id,
    lead_id: options.leadId,
    user_id: actingUserId,
    type: 'status_change',
    body: `Project linked from inspection sale. Production job waits for signed ${t(await loadOrgProfile(supabase, orgId), 'agreement')}.`,
  })

  return {
    customer_id: customerId,
    project_id: projectId,
    production_job_id: null,
  }
}
