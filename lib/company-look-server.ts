import { cookies } from 'next/headers'

import { unverifiedTokenSubject } from '@/lib/auth'
import { getRequestHostFence } from '@/lib/company-host-server'
import { lookStyle, readCompanyLook } from '@/lib/company-look'
import { perRequest } from '@/lib/per-request'
import { getSupabaseSessionFromCookieStore } from '@/lib/supabase/session-cookie'
import { createServiceClient } from '@/lib/supabase/service'

/**
 * ONE company's look as CSS variables, by company id: the root layout's company-address branch above and the crew phone links
 * (/crew/day/[token], /crew/[token]), which have no session: the company comes from the resolved link, never from the request.
 * Plain or any failed read = {}.
 */
export async function loadOrgLookStyle(admin: ReturnType<typeof createServiceClient>, orgId: string | null): Promise<Record<string, string>> {
  if (!orgId) return {}
  try {
    const { data } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
    return lookStyle(readCompanyLook((data as { settings?: unknown } | null)?.settings))
  } catch (e) {
    console.error('[company-look] not readable; plain look', e)
    return {}
  }
}

/**
 * The company look as CSS variables for <html> (root layout), once per request. Staff screens use the `theme-*`
 * classes and the themed CSS in app/globals.css; customer routes (/q, /sign, /signing, /portal, /m, /pay) sit in a `data-look="plain"` layout scope and /crew in its own wrapper, so they stay Plain. No session, Plain, or any failed read = {} (the Plain fallbacks).
 *
 * The root layout stays static-friendly (no token check here): a company address names its company; otherwise the session
 * cookie's user id is read WITHOUT checking the signature (`unverifiedTokenSubject`). That is safe only because the answer
 * is a handful of colors: no data, no access. Every page still checks the session itself.
 */
export const loadRequestLookStyle = perRequest(async (): Promise<Record<string, string>> => {
  try {
    let token: string | null = null
    try {
      token = getSupabaseSessionFromCookieStore(cookies())?.access_token ?? null
    } catch {
      token = null
    }
    if (!token) return {}
    const admin = createServiceClient()
    const fence = await getRequestHostFence()
    let settings: unknown
    if (fence.kind === 'org') {
      return await loadOrgLookStyle(admin, fence.orgId)
    } else {
      const userId = unverifiedTokenSubject(token)
      if (!userId) return {}
      // org-scope-ok: finds the signed-in person's own company (by their user id) to pick its colors; returns colors only
      const { data } = await admin.from('users').select('org_id, orgs(settings)').eq('id', userId).maybeSingle()
      const org = (data as { orgs?: { settings?: unknown } | Array<{ settings?: unknown }> | null } | null)?.orgs
      settings = Array.isArray(org) ? org[0]?.settings : org?.settings
    }
    return lookStyle(readCompanyLook(settings))
  } catch (e) {
    console.error('[company-look] not readable; plain look', e)
    return {}
  }
})
