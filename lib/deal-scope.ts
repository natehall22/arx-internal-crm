/**
 * Closers (rep / sales_rep / closer) see prices, proposals and contracts only on deals they are on.
 * The rule is in SQL (arx_private.opp_mine, migration 202610290080) and also gates their database token (RLS);
 * the service-role APIs ask the same question here so the app and the database cannot disagree.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { isContactScoped, myLeadIds } from '@/lib/contact-scope'
import { chunks } from '@/lib/id-chunks'

const CLOSER_ROLES = new Set(['rep', 'sales_rep', 'closer'])

/** Mirrors public.is_closer_self(). */
export function isCloserScoped(profile: { role?: string | null; is_super_admin?: boolean | null }): boolean {
  return !profile.is_super_admin && CLOSER_ROLES.has(String(profile.role ?? '').toLowerCase().trim())
}

/**
 * Does the opportunity page run the deal-scope check? Always, standalone. Embedded in the Customer File, loadFile's canOpenDeal has
 * decided for whole-company viewers and managers (no "not found" inside a file they can open), but a closer-scoped rep is ALWAYS
 * checked: canOpenDeal's job-board bypass (grantable jobs:view) must not widen the deals a rep sees.
 */
export function pageNeedsDealScopeCheck(embedded: boolean, profile: { role?: string | null; is_super_admin?: boolean | null }): boolean {
  return !embedded || dealScopeMode(profile) === 'self'
}

/** Which of these deals (opportunities) are this user's own (same SQL rule as RLS). */
export async function myOpportunityIds(admin: SupabaseClient, userId: string, ids: string[]): Promise<Set<string>> {
  const unique = Array.from(new Set(ids.filter(Boolean)))
  const mine = new Set<string>()
  if (unique.length === 0) return mine
  const { data, error } = await admin.rpc('my_opportunity_ids', { p_user: userId, p_ids: unique })
  if (error) throw new Error(`my_opportunity_ids: ${error.message}`)
  for (const row of (data ?? []) as Array<string | { my_opportunity_ids?: string }>) mine.add(typeof row === 'string' ? row : String(row.my_opportunity_ids))
  return mine
}

/** A proposal / contract / job belongs to a closer when they created it or its deal is theirs. Everyone else: always true. */
export async function mayAccessDealDoc(
  admin: SupabaseClient,
  profile: { id: string; role?: string | null; is_super_admin?: boolean | null },
  doc: { created_by?: string | null; opportunity_id?: string | null }
): Promise<boolean> {
  if (!isCloserScoped(profile)) return true
  if (doc.created_by === profile.id) return true
  return !!doc.opportunity_id && (await myOpportunityIds(admin, profile.id, [doc.opportunity_id])).has(doc.opportunity_id)
}

// ---------------------------------------------------------------------------------------------------------------------
// Which deals a person sees in the pipeline lists (Opportunities, the Leads list's stage tabs, /api/opportunities/[id]).
// ONE rule, in the database (public.deal_scope_ids, migration 202612030120, built on the same test as arx_private.opp_mine):
//   - reps / closers: deals they are on (owner, setter, assigned, closer on its lead or on one of its appointments);
//   - sales / regional / setter managers: the same for themselves and everyone under them (users.manager_user_id, recursive);
//   - owners, admins, operations, super admins and every other role: all deals (as before).
// Until that migration is applied the helper logs a warning and keeps the previous behaviour (reps: owner / setter / lead closer,
// managers: everything) — in this one place, so no caller carries its own copy.
// ---------------------------------------------------------------------------------------------------------------------

export const TEAM_SCOPED_ROLES = ['sales_manager', 'regional_manager', 'setter_manager'] as const

export type DealViewer = { id: string; org_id: string; role?: string | null; is_super_admin?: boolean | null }
export type DealScope =
  | { kind: 'all' }
  | { kind: 'ids'; ids: Set<string> }
  | { kind: 'legacy'; orFilter: string }

const PAGE = 1000
const CHUNK = 100

/** The ONE role answer: 'self' (reps / closers), 'team' (managers), 'all' (everyone else, super admin). */
export function dealScopeMode(viewer: Pick<DealViewer, 'role' | 'is_super_admin'>): 'all' | 'self' | 'team' {
  if (viewer.is_super_admin) return 'all'
  const role = String(viewer.role ?? '').toLowerCase().trim()
  if (CLOSER_ROLES.has(role)) return 'self'
  if ((TEAM_SCOPED_ROLES as readonly string[]).includes(role)) return 'team'
  return 'all'
}

/** True when the migration that adds public.deal_scope_ids is not applied yet (any other error is a real error). */
function functionMissing(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false
  const m = String(error.message ?? '')
  // An inner missing function (42883 naming something else) is a real error, never "see everything".
  if (error.code === '42883' || error.code === 'PGRST202') return /deal_scope_ids/.test(m)
  return /deal_scope_ids/.test(m) && /(does not exist|schema cache|could not find)/i.test(m)
}

let warnedMissing = false
function warnMissing() {
  if (warnedMissing) return
  warnedMissing = true
  console.warn('deal_scope_ids is not applied (migration 202612030120): deal lists keep the previous scope (reps: own deals; managers: everyone).')
}

/** The previous rule for reps, used only while the migration is unapplied. */
async function legacyRepFilter(admin: SupabaseClient, orgId: string, userId: string): Promise<string> {
  const { data } = await admin.from('leads').select('id').eq('org_id', orgId).eq('closer_user_id', userId)
  const closerLeadIds = (data ?? []).map((r: { id: string }) => r.id)
  const parts = [`owner_user_id.eq.${userId}`, `setter_user_id.eq.${userId}`]
  if (closerLeadIds.length > 0) parts.push(`lead_id.in.(${closerLeadIds.join(',')})`)
  return parts.join(',')
}

/** Load the viewer's scope once per request. A real database error throws (never "see everything"). */
export async function loadDealScope(admin: SupabaseClient, viewer: DealViewer): Promise<DealScope> {
  const mode = dealScopeMode(viewer)
  if (mode === 'all') return { kind: 'all' }
  const ids = new Set<string>()
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await admin.rpc('deal_scope_ids', { p_org: viewer.org_id, p_user: viewer.id, p_team: mode === 'team' }).range(from, from + PAGE - 1)
    if (error) {
      if (!functionMissing(error)) throw new Error(`deal_scope_ids: ${error.message}`)
      warnMissing()
      return mode === 'team' ? { kind: 'all' } : { kind: 'legacy', orFilter: await legacyRepFilter(admin, viewer.org_id, viewer.id) }
    }
    for (const row of (data ?? []) as Array<string | { deal_scope_ids?: string }>) ids.add(typeof row === 'string' ? row : String(row.deal_scope_ids))
    if ((data ?? []).length < PAGE) break
  }
  return { kind: 'ids', ids }
}

/**
 * Run a deals query under a scope. `build` returns a FRESH query each call (a filtered scope runs it once per chunk of ids).
 * `paged` reads every page of an unchunked scope (the caller's query should be ordered). Results are concatenated; the caller sorts.
 */
export async function fetchScopedDeals<T = Record<string, unknown>>(
  scope: DealScope,
  build: () => any,
  opts: { paged?: boolean } = {}
): Promise<{ data: T[] | null; error: { message: string } | null }> {
  const run = async (make: () => any, out: T[]): Promise<{ message: string } | null> => {
    if (!opts.paged) {
      const { data, error } = await make()
      if (error) return error
      out.push(...((data ?? []) as T[]))
      return null
    }
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await make().range(from, from + PAGE - 1)
      if (error) return error
      out.push(...((data ?? []) as T[]))
      if ((data ?? []).length < PAGE) return null
    }
  }
  if (scope.kind === 'ids') {
    // The chunks are read at the same time; results are joined in chunk order (as before).
    const parts = await Promise.all(
      chunks(Array.from(scope.ids), CHUNK).map(async (chunk) => {
        const part: T[] = []
        const error = await run(() => build().in('id', chunk), part)
        return { part, error }
      })
    )
    const failed = parts.find((p) => p.error)
    if (failed) return { data: null, error: failed.error }
    return { data: parts.flatMap((p) => p.part), error: null }
  }
  const out: T[] = []
  const error = await run(() => (scope.kind === 'legacy' ? build().or(scope.orFilter) : build()), out)
  return error ? { data: null, error } : { data: out, error: null }
}

/** One deal: may this person open it? Same rule as the lists (`deal` needs id, owner, setter, lead_id for the unapplied-migration fallback). */
export async function dealInViewerScope(
  admin: SupabaseClient,
  viewer: DealViewer,
  deal: { id: string; owner_user_id?: string | null; setter_user_id?: string | null; lead_id?: string | null }
): Promise<boolean> {
  const mode = dealScopeMode(viewer)
  if (mode === 'all') return true
  const { data, error } = await admin.rpc('deal_scope_ids', { p_org: viewer.org_id, p_user: viewer.id, p_team: mode === 'team', p_ids: [deal.id] })
  if (!error) return ((data ?? []) as unknown[]).length > 0
  if (!functionMissing(error)) throw new Error(`deal_scope_ids: ${error.message}`)
  warnMissing()
  if (mode === 'team') return true
  if (deal.owner_user_id === viewer.id || deal.setter_user_id === viewer.id) return true
  if (!deal.lead_id) return false
  const { data: lead } = await admin.from('leads').select('closer_user_id').eq('id', deal.lead_id).eq('org_id', viewer.org_id).maybeSingle()
  return lead?.closer_user_id === viewer.id
}

// (Lives here, not in a route file, so every route that edits a deal asks the same question.)
// Plain reps (rep/sales_rep/closer) may only reach an opportunity they own, set, or are the
// assigned closer on via the linked lead — same three checks the list endpoint
// (app/api/opportunities/route.ts GET) uses to scope org-wide browsing. Everyone else
// (managers, admins, and any other role) is unrestricted here, matching that same list
// endpoint's `isRep` gate: only rep/sales_rep/closer get narrowed, nobody else does today.
export async function canRepAccessOpportunity(
  adminClient: SupabaseClient,
  profile: { role: string; org_id: string; custom_role_id?: string | null; is_super_admin?: boolean | null },
  userId: string,
  opportunity: { id: string; owner_user_id: string | null; setter_user_id: string | null; lead_id: string | null }
): Promise<boolean> {
  // Setters / canvassers: deals they are on, or on a lead of theirs (lib/contact-scope.ts — same rule as the database).
  if (await isContactScoped(adminClient, { id: userId, role: profile.role, custom_role_id: profile.custom_role_id ?? null, is_super_admin: profile.is_super_admin ?? null })) {
    if ([opportunity.owner_user_id, opportunity.setter_user_id, (opportunity as { assigned_user_id?: string | null }).assigned_user_id].includes(userId)) return true
    return !!opportunity.lead_id && (await myLeadIds(adminClient, userId, [opportunity.lead_id])).has(opportunity.lead_id)
  }
  // Everyone else: the ONE deal scope the lists use (lib/deal-scope.ts — reps their deals, managers their team, the rest all).
  return dealInViewerScope(adminClient, { id: userId, org_id: profile.org_id, role: profile.role, is_super_admin: profile.is_super_admin }, opportunity)
}

