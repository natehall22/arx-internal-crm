import { cookies } from 'next/headers'

import { unverifiedTokenSubject } from '@/lib/auth'
import { currentRequestCompanyInput, getRequestHostFence } from '@/lib/company-host-server'
import { categoryColorVars } from '@/lib/color-code'
import { DEFAULT_LOOK_PRESET, lookStyle, readCompanyLook, settingsOfRow, sisuStyle, softColorsOn } from '@/lib/company-look'
import { isHqHost } from '@/lib/hq/host'
import { perRequest } from '@/lib/per-request'
import { getSupabaseSessionFromCookieStore } from '@/lib/supabase/session-cookie'
import { createServiceClient } from '@/lib/supabase/service'

/**
 * ONE company's look as CSS variables, by company id: the root layout's company-address branch above and the crew phone links
 * (/crew/day/[token], /crew/[token]), which have no session: the company comes from the resolved link, never from the request.
 * Plain or any failed read = {}.
 */
export async function loadOrgLookStyle(admin: ReturnType<typeof createServiceClient>, orgId: string | null): Promise<Record<string, string>> {
  return lookStyle(readCompanyLook(await loadOrgSettings(admin, orgId)))
}

/** `orgs.settings`, or null on any failed read (the look and colors then stay at their defaults). */
async function loadOrgSettings(admin: ReturnType<typeof createServiceClient>, orgId: string | null): Promise<unknown> {
  if (!orgId) return null
  try {
    const { data, error } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
    if (error) console.error('[company-look] company settings not readable; plain look', error.message)
    return settingsOfRow(data)
  } catch (e) {
    console.error('[company-look] not readable; plain look', e)
    return null
  }
}

/**
 * The company look as CSS variables for <html> (root layout), once per request. Staff screens use the `theme-*`
 * classes and the themed CSS in app/globals.css; customer routes (/q, /sign, /portal, /m, /pay) sit in a `data-look="plain"` layout scope and /crew in its own wrapper, so they stay Plain. No session, Plain, or any failed read = {} (the Plain fallbacks).
 *
 * The root layout stays static-friendly (no token check here): a company address names its company; otherwise the session
 * cookie's user id is read WITHOUT checking the signature (`unverifiedTokenSubject`). That is safe only because the answer
 * is a handful of colors: no data, no access. Every page still checks the session itself.
 */
export const loadRequestLookStyle = perRequest(async (): Promise<Record<string, string>> => {
  // HQ is no company's address (lib/hq/): it wears the CRM's own look, the one a new company starts with.
  if (isHqHost(currentRequestCompanyInput().host)) return lookStyle({ preset: DEFAULT_LOOK_PRESET })
  return lookStyle(readCompanyLook(await loadRequestOrgSettings()))
})

/**
 * The Sisu layouts' `<style>`: the company's two Sisu colors on :root, so pop-ups (drawn outside the layout) get them too.
 * Both are hex from `sisuColors`.
 */
export async function loadRequestSisuCss(): Promise<string> {
  const look = readCompanyLook(isHqHost(currentRequestCompanyInput().host) ? null : await loadRequestOrgSettings())
  return `:root{${Object.entries(sisuStyle(look)).map(([k, v]) => `${k}:${v}`).join(';')}}`
}

/** Category colors with symbols are on for the signed-in company (same settings read). False on any failed read. */
export const loadRequestSoftColors = perRequest(async (): Promise<boolean> => {
  if (isHqHost(currentRequestCompanyInput().host)) return false
  return softColorsOn(readCompanyLook(await loadRequestOrgSettings()))
})

/** The company's picked trade / category colors as CSS variables (lib/color-code.ts), from the same settings read. */
export const loadRequestColorVars = perRequest(async (): Promise<Record<string, string>> => categoryColorVars(await loadRequestOrgSettings()))

const loadRequestOrgSettings = perRequest(async (): Promise<unknown> => {
  try {
    let token: string | null = null
    try {
      token = getSupabaseSessionFromCookieStore(cookies())?.access_token ?? null
    } catch {
      token = null
    }
    if (!token) return null
    const admin = createServiceClient()
    const fence = await getRequestHostFence()
    if (fence.kind === 'org') return await loadOrgSettings(admin, fence.orgId)
    const userId = unverifiedTokenSubject(token)
    if (!userId) return null
    // Two steps on purpose: embedding orgs from users is ambiguous (users.org_id AND orgs.install_scheduling_user_id), and
    // PostgREST refuses an ambiguous embed, which silently left every company Plain on hosts without a company address.
    // org-scope-ok: finds the signed-in person's own company (by their user id) to pick its colors; returns colors only.
    const { data, error } = await admin.from('users').select('org_id').eq('id', userId).maybeSingle()
    if (error) console.error('[company-look] user company not readable; plain look', error.message)
    return await loadOrgSettings(admin, (data as { org_id?: string | null } | null)?.org_id ?? null)
  } catch (e) {
    console.error('[company-look] not readable; plain look', e)
    return null
  }
})

/** The signed-in person's id, for their own screen theme (lib/theme-mode.ts). Read unverified like the look: it only picks light or dark. */
export const loadRequestViewerId = perRequest(async (): Promise<string | null> => {
  try {
    const token = getSupabaseSessionFromCookieStore(cookies())?.access_token
    return token ? unverifiedTokenSubject(token) : null
  } catch {
    return null
  }
})
