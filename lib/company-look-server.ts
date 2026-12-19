import { cookies } from 'next/headers'

import { unverifiedTokenSubject } from '@/lib/auth'
import { getRequestHostFence } from '@/lib/company-host-server'
import { lookStyle, readCompanyLook } from '@/lib/company-look'
import { perRequest } from '@/lib/per-request'
import { getSupabaseSessionFromCookieStore } from '@/lib/supabase/session-cookie'
import { createServiceClient } from '@/lib/supabase/service'

/**
 * The company look as CSS variables for <html> (root layout), once per request. Only staff screens use the `theme-*`
 * classes, so customer pages are unaffected. No session, Plain, or any failed read = {} (the Plain fallbacks).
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
      const { data } = await admin.from('orgs').select('settings').eq('id', fence.orgId).maybeSingle()
      settings = (data as { settings?: unknown } | null)?.settings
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
