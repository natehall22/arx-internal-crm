/**
 * The staff side's identity check (server only): "is the person REALLY signed in, and are they platform support staff?" —
 * decided from their own session (getRealAuthContext ignores any support cookie), against `platform_support_staff`, on this
 * address's company fence (so /support exists only where the operator's own company is served, never on a customer's address).
 */
import { NextResponse } from 'next/server'

import type { SupabaseClient } from '@supabase/supabase-js'

import { getRealAuthContext, type AuthContext } from '@/lib/auth'
import { platformOrgId } from '@/lib/company-host'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { createServiceClient } from '@/lib/supabase/service'
import { isPlatformStaff } from '@/lib/support/access'

export async function getPlatformStaffContext(): Promise<AuthContext | null> {
  const ctx = await getRealAuthContext()
  if (!ctx) return null
  return (await isPlatformStaff(createServiceClient(), ctx.authUser.id)) ? ctx : null
}

export type PlatformOrgProblem = 'not_found' | 'unreadable' | 'has_subdomain' | 'original_brand' | 'non_staff_users'

/**
 * Is env PLATFORM_ORG_ID really the platform org? It must be an org with no web address, not the original company, whose only
 * users are platform staff. Anything else would put a real company behind hq (or hq's account inside a company), so every problem
 * is logged LOUDLY (console.error). [] = fine, or the platform address is off. Called by /support and the deploy health check.
 */
export async function platformOrgProblems(admin: SupabaseClient): Promise<PlatformOrgProblem[]> {
  const id = platformOrgId()
  if (!id) return []
  const problems: PlatformOrgProblem[] = []
  try {
    const { data: org, error } = await admin.from('orgs').select('id, subdomain, original_brand').eq('id', id).maybeSingle()
    if (error) problems.push('unreadable')
    else if (!org) problems.push('not_found')
    else {
      const row = org as { subdomain?: string | null; original_brand?: boolean | null }
      if (row.subdomain) problems.push('has_subdomain')
      if (row.original_brand === true) problems.push('original_brand')
      const { data: users, error: uErr } = await admin.from('users').select('id').eq('org_id', id)
      const { data: staff, error: sErr } = await admin.from('platform_support_staff').select('user_id')
      if (uErr || sErr) problems.push('unreadable')
      else {
        const staffIds = new Set(((staff as Array<{ user_id: string }> | null) ?? []).map((s) => s.user_id))
        if (((users as Array<{ id: string }> | null) ?? []).some((u) => !staffIds.has(u.id))) problems.push('non_staff_users')
      }
    }
  } catch {
    problems.push('unreadable')
  }
  if (problems.length) console.error(`[platform] PLATFORM_ORG_ID IS MISCONFIGURED (${problems.join(', ')}): it must name an org with no web address, not the original company, whose only users are platform staff. See docs/support-access.md → HQ setup.`)
  return problems
}

/** API guard for the staff routes: a cross-site write, a signed-out person and a non-staff person are all refused. */
export async function requirePlatformStaffApi(request?: Request): Promise<{ ctx: AuthContext } | { error: NextResponse }> {
  if (request && request.method !== 'GET' && crossSiteWrite(request)) return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  const ctx = await getPlatformStaffContext()
  // Not staff looks exactly like not found: the existence of this door is not advertised.
  if (!ctx) return { error: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
  return { ctx }
}
