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

/** The typed sources the view lists whatever else is filled in (plus anything starting "website"). Parity-tested against the view's SQL. */
export const ALWAYS_LISTED_SOURCES: readonly string[] = ['web', 'yelp', 'referral', 'call_in', 'facebook-ad', 'ad_campaign']

/**
 * What a typed-in lead is missing to show in Leads; null = it can be saved. A lead with a listed source shows as it is, any other
 * needs a name and a phone or an email. A blank one is never saved.
 */
export function newLeadGaps(lead: { name: string; phone: string; email: string; address: string; source: string }): { name: boolean; contact: boolean } | null {
  const name = !!lead.name.trim()
  const contact = !!(lead.phone.trim() || lead.email.trim())
  const source = lead.source.trim().toLowerCase()
  const listed = ALWAYS_LISTED_SOURCES.includes(source) || source.startsWith('website')
  if ((name && contact) || (listed && (name || contact || !!lead.address.trim()))) return null
  return { name: !name, contact: !contact }
}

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
 *
 * The chain (filters, order, range) is recorded and run when awaited. If the view turns out to be gone (dropped after this server
 * saw it), the cache is cleared and the SAME chain is re-run on the old path, so a warm server never answers 500 for it.
 */
export function selectPipelineLeads(
  admin: SupabaseClient,
  viewReady: boolean,
  orgId: string,
  columns: string,
  opts?: { count?: 'exact'; head?: boolean }
): any {
  const ops: Array<[string, unknown[]]> = []
  const build = (useView: boolean): any => {
    let q: any = useView
      ? admin.from(PIPELINE_LEADS_VIEW).select(columns, opts).eq('org_id', orgId)
      : admin.from('leads').select(columns, opts).eq('org_id', orgId).eq('lead_in_pipeline', true)
    for (const [method, args] of ops) q = q[method](...args)
    return q
  }
  const run = async (): Promise<any> => {
    if (!viewReady) return await build(false)
    const res = await build(true)
    if (res?.error && viewMissing(res.error)) {
      console.warn('pipeline_leads view went missing: falling back to lead_in_pipeline.')
      viewKnown = { present: false, at: Date.now() }
      return await build(false)
    }
    return res
  }
  const chain: any = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === 'then') return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => run().then(resolve, reject)
        return (...args: unknown[]) => {
          ops.push([String(prop), args])
          return chain
        }
      },
    }
  )
  return chain
}

/** Test hook: forget the cached probe. */
export function __resetPipelineLeadsProbe() {
  viewKnown = null
}
