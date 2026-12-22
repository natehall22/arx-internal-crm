import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Job notes live in the deal's thread (`activities`). These two functions are what every old
 * `production_job_notes` reader/writer now goes through, so there is still exactly one place notes are stored.
 * A job with no deal (lot / builder jobs from Add lots) keeps its notes on the job itself: an `activities` row with
 * `production_job_id` + `project_id` + the job's customer and no opportunity (see `JobAnchor` in post-message.ts).
 */

type JobDeal = { dealId: string | null; customerId: string | null; leadId: string | null; projectId: string | null }

/** job → project → opportunity (the deal that owns the thread). With no deal, `customerId` is the job's own customer. */
export async function dealIdForJob(admin: SupabaseClient, orgId: string, jobId: string): Promise<JobDeal> {
  const { data: job } = await admin.from('production_jobs').select('project_id, customer_id').eq('id', jobId).eq('org_id', orgId).maybeSingle()
  const j = job as { project_id: string | null; customer_id: string | null } | null
  const projectId = j?.project_id ?? null
  const none: JobDeal = { dealId: null, customerId: j?.customer_id ?? null, leadId: null, projectId }
  if (!projectId) return none
  const { data: project } = await admin.from('projects').select('opportunity_id').eq('id', projectId).eq('org_id', orgId).maybeSingle()
  const oppId = (project as { opportunity_id: string | null } | null)?.opportunity_id
  if (!oppId) return none
  const { data: opp } = await admin.from('opportunities').select('customer_id, lead_id').eq('id', oppId).eq('org_id', orgId).maybeSingle()
  const o = opp as { customer_id: string | null; lead_id: string | null } | null
  return { dealId: oppId, customerId: o?.customer_id ?? null, leadId: o?.lead_id ?? null, projectId }
}

/** Every job of a deal (all its projects). Used to show notes written on a job while it had no deal. */
export async function jobIdsForDeal(admin: SupabaseClient, orgId: string, dealId: string): Promise<string[]> {
  const { data: projects } = await admin.from('projects').select('id').eq('opportunity_id', dealId).eq('org_id', orgId)
  const projectIds = ((projects ?? []) as Array<{ id: string }>).map((p) => p.id)
  if (projectIds.length === 0) return []
  const { data: jobs } = await admin.from('production_jobs').select('id').eq('org_id', orgId).in('project_id', projectIds)
  return ((jobs ?? []) as Array<{ id: string }>).map((j) => j.id)
}

/** job id → its deal id, for jobs whose project now has a deal (jobs with none are left out). */
export async function dealIdsForJobs(admin: SupabaseClient, orgId: string, jobIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const ids = Array.from(new Set(jobIds))
  if (ids.length === 0) return out
  const { data: jobs } = await admin.from('production_jobs').select('id, project_id').eq('org_id', orgId).in('id', ids)
  const js = (jobs ?? []) as Array<{ id: string; project_id: string | null }>
  const projectIds = Array.from(new Set(js.map((j) => j.project_id).filter((x): x is string => !!x)))
  if (projectIds.length === 0) return out
  const { data: projects } = await admin.from('projects').select('id, opportunity_id').eq('org_id', orgId).in('id', projectIds)
  const opp = new Map(((projects ?? []) as Array<{ id: string; opportunity_id: string | null }>).map((p) => [p.id, p.opportunity_id]))
  for (const j of js) {
    const d = j.project_id ? opp.get(j.project_id) : null
    if (d) out.set(j.id, d)
  }
  return out
}

/**
 * THE rule for "this row belongs to this deal's conversation": written on the deal, or written on one of the deal's jobs
 * while that job had no deal (`opportunity_id` null, anchored by `production_job_id`). Such a row reads as on the deal.
 */
export function rowOnDeal(row: { opportunity_id: string | null; production_job_id?: string | null }, dealId: string, dealJobIds: readonly string[]): boolean {
  if (row.opportunity_id) return row.opportunity_id === dealId
  return !!row.production_job_id && dealJobIds.includes(row.production_job_id)
}

/** The production job (if any) behind a deal, so Production/Crew messages can be listed per job. */
export async function jobIdForDeal(admin: SupabaseClient, orgId: string, dealId: string): Promise<string | null> {
  const { data: project } = await admin.from('projects').select('id').eq('opportunity_id', dealId).eq('org_id', orgId).order('created_at', { ascending: false }).limit(1).maybeSingle()
  const projectId = (project as { id: string } | null)?.id
  if (!projectId) return null
  const { data: job } = await admin.from('production_jobs').select('id').eq('project_id', projectId).eq('org_id', orgId).order('created_at', { ascending: false }).limit(1).maybeSingle()
  return (job as { id: string } | null)?.id ?? null
}

/**
 * System/handoff job notes (cancellation, supplier order, project handoff). Audience Production, so setters never see
 * them. `system` rows collapse into "⟳ n updates" in the thread; `handoff` is a real, pinned Production message.
 */
export async function writeJobNote(
  admin: SupabaseClient,
  args: { orgId: string; jobId: string; userId: string | null; body: string; kind: 'system' | 'handoff' }
): Promise<{ ok: boolean; error?: string }> {
  const { dealId, customerId, leadId, projectId } = await dealIdForJob(admin, args.orgId, args.jobId)
  if (!dealId && !projectId) {
    // Callers fire and forget: say it loudly, or a lost note is invisible.
    console.error('[writeJobNote] job not found, note not saved', { orgId: args.orgId, jobId: args.jobId, kind: args.kind })
    return { ok: false, error: 'Job not found' }
  }
  const { error } = await admin.from('activities').insert({
    org_id: args.orgId,
    opportunity_id: dealId,
    customer_id: customerId,
    lead_id: leadId,
    ...(dealId ? {} : { project_id: projectId }),
    production_job_id: args.jobId,
    user_id: args.userId,
    type: 'note',
    body: args.body,
    origin: args.kind === 'system' ? 'system' : 'human',
    audience: 'production',
    source: 'system',
    pinned_at: args.kind === 'handoff' ? new Date().toISOString() : null,
    pin_scope: args.kind === 'handoff' ? 'deal' : null,
  })
  if (error) {
    console.error('[writeJobNote] insert failed, note not saved', { orgId: args.orgId, jobId: args.jobId, kind: args.kind, error: error.message })
    return { ok: false, error: error.message }
  }
  return { ok: true }
}

export type JobNote = {
  id: string
  note: string
  created_at: string
  user_id: string | null
  author_name: string | null
  share_with_sub: boolean
  /** Price-flagged thread message: never shown to people barred from sales docs (`canReadMessage`). Legacy notes: false. */
  restricted_pricing: boolean
}

/**
 * Notes for a job, newest first. `crewOnly` = what may go on a sub/crew packet: Crew-audience messages that are not
 * price-flagged, plus legacy notes explicitly shared with the sub. Otherwise Production + Crew (the job page).
 * Legacy `production_job_notes` rows that were not copied into the thread yet are included so nothing disappears
 * between deploy and data fix; copied ones are matched by legacy_ref and not shown twice.
 */
export async function loadJobNotes(
  admin: SupabaseClient,
  orgId: string,
  jobId: string,
  opts: { crewOnly?: boolean; limit?: number } = {}
): Promise<JobNote[]> {
  const limit = opts.limit ?? 50
  const { dealId } = await dealIdForJob(admin, orgId, jobId)
  const out: JobNote[] = []
  const copied = new Set<string>()
  const audiences = opts.crewOnly ? ['crew'] : ['production', 'crew']
  const cols = 'id, body, created_at, user_id, audience, restricted_pricing, origin, legacy_ref, users(full_name)'
  // Notes written on the job while it had no deal (no opportunity, anchored by production_job_id) stay on it after a deal is linked.
  const [onDeal, onJob] = await Promise.all([
    dealId
      ? admin.from('activities').select(cols).eq('org_id', orgId).eq('opportunity_id', dealId).in('audience', audiences).is('deleted_at', null).order('created_at', { ascending: false }).limit(limit)
      : Promise.resolve({ data: [] as unknown[] }),
    admin.from('activities').select(cols).eq('org_id', orgId).is('opportunity_id', null).eq('production_job_id', jobId).in('audience', audiences).is('deleted_at', null).order('created_at', { ascending: false }).limit(limit),
  ])
  const seenIds = new Set<string>()
  for (const r of [...(onDeal.data ?? []), ...(onJob.data ?? [])] as unknown as Array<{ id: string; body: string; created_at: string; user_id: string | null; audience: string; restricted_pricing: boolean | null; legacy_ref: { table?: string; id?: string } | null; users: { full_name: string | null } | { full_name: string | null }[] | null }>) {
    if (seenIds.has(r.id)) continue
    seenIds.add(r.id)
    if (opts.crewOnly && r.restricted_pricing) continue
    if (r.legacy_ref?.table === 'production_job_notes' && r.legacy_ref.id) copied.add(r.legacy_ref.id)
    const u = Array.isArray(r.users) ? r.users[0] : r.users
    out.push({ id: r.id, note: r.body, created_at: r.created_at, user_id: r.user_id, author_name: u?.full_name ?? null, share_with_sub: r.audience === 'crew', restricted_pricing: r.restricted_pricing === true })
  }
  // copies outside the page window must still suppress their legacy twin
  const { data: refs } = dealId ? await admin.from('activities').select('legacy_ref').eq('org_id', orgId).eq('opportunity_id', dealId).not('legacy_ref', 'is', null) : { data: [] }
  for (const r of (refs ?? []) as Array<{ legacy_ref: { table?: string; id?: string } | null }>) {
    if (r.legacy_ref?.table === 'production_job_notes' && r.legacy_ref.id) copied.add(r.legacy_ref.id)
  }
  let legacy = admin.from('production_job_notes').select('id, note, created_at, user_id, share_with_sub, users(full_name)').eq('job_id', jobId)
  if (opts.crewOnly) legacy = legacy.eq('share_with_sub', true)
  const { data: old } = await legacy.order('created_at', { ascending: false }).limit(limit)
  for (const r of (old ?? []) as unknown as Array<{ id: string; note: string; created_at: string; user_id: string | null; share_with_sub: boolean | null; users: { full_name: string | null } | { full_name: string | null }[] | null }>) {
    if (copied.has(r.id)) continue
    const u = Array.isArray(r.users) ? r.users[0] : r.users
    out.push({ id: r.id, note: r.note, created_at: r.created_at, user_id: r.user_id, author_name: u?.full_name ?? null, share_with_sub: r.share_with_sub === true, restricted_pricing: false })
  }
  return out.sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, limit)
}
