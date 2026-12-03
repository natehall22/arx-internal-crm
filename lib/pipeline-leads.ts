import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Where server-side lead lists read "leads in the pipeline" from.
 *
 * The rule is public.lead_in_pipeline (migration 202610290040). As a computed column Postgres runs it once per lead row, which is
 * ~450 ms per scan for the original company's ~18k rows. The view public.pipeline_leads (migration 202612040020) is the same rule
 * inline (parity-tested), so one scan is ~60-125 ms. Service role only: the view has no grant for signed-in browsers.
 *
 * Until the migration is applied the probe fails and every query falls back to `leads` + `lead_in_pipeline = true` (the old path,
 * same rows). A missing view is re-checked after a minute; a found one is remembered for the life of the server.
 */
export const PIPELINE_LEADS_VIEW = 'pipeline_leads'

let viewKnown: { present: boolean; at: number } | null = null

function viewMissing(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false
  if (error.code === '42P01' || error.code === 'PGRST205') return true
  return /pipeline_leads/.test(String(error.message ?? '')) && /(does not exist|schema cache|could not find)/i.test(String(error.message ?? ''))
}

/** True when public.pipeline_leads can be read. Any probe error = false (the old path is always safe), only "missing" is cached. */
export async function pipelineLeadsViewReady(admin: SupabaseClient, orgId: string): Promise<boolean> {
  if (viewKnown && (viewKnown.present || Date.now() - viewKnown.at < 60_000)) return viewKnown.present
  const { error } = await admin.from(PIPELINE_LEADS_VIEW).select('id').eq('org_id', orgId).limit(1)
  if (!error) {
    viewKnown = { present: true, at: Date.now() }
    return true
  }
  if (viewMissing(error)) {
    if (!viewKnown) console.warn('pipeline_leads view is not applied (migration 202612040020): lead lists use the slower lead_in_pipeline filter.')
    viewKnown = { present: false, at: Date.now() }
  } else {
    console.error('pipeline_leads probe failed (using lead_in_pipeline):', error.message)
  }
  return false
}

/**
 * A fresh, company-scoped `select` on the pipeline leads: the view when it is there, else `leads` with the computed-column filter.
 * Only plain columns: embeds (owner name, campaign, source) are read from `leads` by id.
 */
export function selectPipelineLeads(
  admin: SupabaseClient,
  viewReady: boolean,
  orgId: string,
  columns: string,
  opts?: { count?: 'exact'; head?: boolean }
): any {
  return viewReady
    ? admin.from(PIPELINE_LEADS_VIEW).select(columns, opts).eq('org_id', orgId)
    : admin.from('leads').select(columns, opts).eq('org_id', orgId).eq('lead_in_pipeline', true)
}

/** Test hook: forget the cached probe. */
export function __resetPipelineLeadsProbe() {
  viewKnown = null
}
