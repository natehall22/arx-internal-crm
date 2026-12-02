import type { SupabaseClient } from '@supabase/supabase-js'

/** Roles that see only their own deals in the Opportunities list (everyone else is company-wide there). */
export const OPPORTUNITY_REP_ROLES = ['rep', 'sales_rep', 'closer'] as const

export function isOpportunityRep(role: string | null | undefined): boolean {
  return (OPPORTUNITY_REP_ROLES as readonly string[]).includes(String(role ?? ''))
}

/**
 * The ONE "which deals does this person see" rule for the Opportunities list: reps / closers see deals they own, set, or sit on
 * as the lead's closer (lead.closer_user_id is the source of truth once the calendar reassigns a rep). Moved out of
 * app/api/opportunities/route.ts unchanged so the Leads list's stage logic asks the same question.
 * Returns the PostgREST `or` filter to apply (`query.or(filter)`), or null when this person sees the whole company.
 * (A filter string, not a query: a query builder is thenable, so an async function returning one would run it.)
 */
export async function opportunityRepScopeFilter(admin: SupabaseClient, orgId: string, userId: string, role: string | null | undefined): Promise<string | null> {
  if (!isOpportunityRep(role)) return null
  const { data: closerLeadRows } = await admin.from('leads').select('id').eq('org_id', orgId).eq('closer_user_id', userId)
  const leadIdsWhereCloser = (closerLeadRows || []).map((r: { id: string }) => r.id)
  const orParts = [`owner_user_id.eq.${userId}`, `setter_user_id.eq.${userId}`]
  if (leadIdsWhereCloser.length > 0) orParts.push(`lead_id.in.(${leadIdsWhereCloser.join(',')})`)
  return orParts.join(',')
}
