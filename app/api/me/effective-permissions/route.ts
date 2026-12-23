import { NextResponse } from 'next/server'

import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { requireAuthApi } from '@/lib/auth'
import { mayAddCustomerByHand } from '@/lib/customer-file/create-customer'
import { canEditCustomerRecordsFromPermissionNames } from '@/lib/permissions'
import { resolveThreadViewer } from '@/lib/threads/viewer'
import { brandDocument, getOrgBrand, usesOriginalCompanyAssets } from '@/lib/org-brand'
import { clientBrandNames } from '@/lib/org-brand-client'
import { clientOrgProfile, loadOrgProfile } from '@/lib/org-profile'
import { isPayWeekEnabled } from '@/lib/payroll-flag'
import { isSuperAdmin } from '@/lib/super-admin'
import { createServiceClient } from '@/lib/supabase/service'
import { orgLogoHref } from '@/lib/files/files-object'
import { opsHasRoleDashboard } from '@/lib/dashboard-cards-server'
import { canViewTeamStatus } from '@/lib/team-status-server'
import { loadOrgTimeZone } from '@/lib/org-time-zone'

export const dynamic = 'force-dynamic'

/** The caller's own company's chrome branding: name + logo hrefs (public logo route, dark variant for the dark nav). Not money, so every role gets it. */
async function loadNavBranding(admin: ReturnType<typeof createServiceClient>, orgId: string, name: string) {
  let logoHref: string | null = null
  let logoDarkHref: string | null = null
  try {
    const { data, error } = await admin
      .from('orgs')
      .select('logo_url, settings_logo:settings->logo_url, settings_logo_dark:settings->logo_dark_url')
      .eq('id', orgId)
      .maybeSingle()
    if (error) throw error
    const row = data as { logo_url?: string | null; settings_logo?: unknown; settings_logo_dark?: unknown } | null
    const org = { logo_url: row?.logo_url ?? null, settings: { logo_url: row?.settings_logo, logo_dark_url: row?.settings_logo_dark } }
    logoHref = orgLogoHref(orgId, org)
    logoDarkHref = orgLogoHref(orgId, org, { variant: 'dark' })
  } catch (e) {
    console.error('GET /api/me/effective-permissions: org logo not readable', orgId, e)
  }
  return { name, logoHref, logoDarkHref }
}

export async function GET() {
  try {
    const { authUser, profile } = await requireAuthApi()
    const admin = createServiceClient()

    const [{ fullAccess, permissionNames }, orgProfile, orgBrand] = await Promise.all([
      resolveEffectivePermissionNames(admin, authUser.id, {
        role: profile.role as string,
        custom_role_id: profile.custom_role_id,
      }),
      loadOrgProfile(admin, profile.org_id),
      getOrgBrand(admin, profile.org_id),
    ])

    // Whether the New customer sheet may offer "Save builder" (the same rule the route enforces), so reps and field roles read "ask the office" instead of meeting a refusal.
    // Never fails the whole endpoint: a lookup problem answers false.
    const canAddCustomer = await resolveThreadViewer(admin, profile as never)
      .then((v) => mayAddCustomerByHand(v, canEditCustomerRecordsFromPermissionNames({ fullAccess, permissionNames }), profile.role as string))
      .catch(() => false)

    // The menu's "Dashboard" for an ops-only person: only when role dashboards are on and they get the ops preset. Read only for
    // the operations role (nobody else's menu item depends on it); any failure answers false.
    // The company settings are read once, and only for the people whose menu depends on them (operations, owners / office).
    const needsSettings = profile.role === 'operations' || isSuperAdmin(profile) || fullAccess || permissionNames.has('jobs:view') || permissionNames.has('jobs:edit')
    const orgSettings = needsSettings
      ? await admin.from('orgs').select('settings').eq('id', profile.org_id).maybeSingle().then(({ data }) => (data as { settings?: unknown } | null)?.settings, () => undefined)
      : undefined
    const roleDashboard = profile.role === 'operations' && !isSuperAdmin(profile) && orgSettings !== undefined
      ? await opsHasRoleDashboard(admin, profile as never, orgSettings).catch(() => false)
      : false
    // "Team" in the menu (who's where): owners / office, company setting on, never field roles. Any failure answers false.
    const teamStatus = orgSettings !== undefined ? await canViewTeamStatus(admin, profile as never, { fullAccess, permissionNames }, orgSettings) : false

    // The custom role's name words (the menu treats a custom role NAMED like a field role as one, lib/nav-context.ts). Nav read
    // these from the browser, which holds no database session, so they were always blank. Company-scoped; a failed read = none.
    let customRole: { name: string | null; display_name: string | null } | null = null
    if (profile.custom_role_id) {
      const { data: cr } = await admin
        .from('custom_roles')
        .select('name, display_name')
        .eq('id', profile.custom_role_id as string)
        .eq('org_id', profile.org_id as string)
        .maybeSingle()
        .then((r) => r, () => ({ data: null }))
      if (cr) customRole = { name: (cr as { name?: string | null }).name ?? null, display_name: (cr as { display_name?: string | null }).display_name ?? null }
    }

    const documentBrand = brandDocument(orgBrand)
    const org = await loadNavBranding(admin, profile.org_id as string, documentBrand.name)
    const timeZone = await loadOrgTimeZone(admin, profile.org_id as string)

    return NextResponse.json({
      role: profile.role,
      customRole,
      superAdmin: isSuperAdmin(profile),
      fullAccess,
      canAddCustomer,
      permissions: Array.from(permissionNames).sort(),
      // Server-side feature flags the client needs (the new payroll screens ship OFF; company feature switches,
      // lib/org-features.ts — and the industry profile's words/menu/price book lists, lib/org-profile.ts — read
      // client-side through hooks/useOrgFeatures.ts). `features` is the profile-aware map (one rule, resolveOrgFeatures).
      org,
      flags: { timeZone, roleDashboard, teamStatus, payWeek: isPayWeekEnabled(), features: orgProfile.features, profile: clientOrgProfile(orgProfile), brand: { ...clientBrandNames(documentBrand), original: usesOriginalCompanyAssets(orgBrand) } },
    })
  } catch (e) {
    if (e instanceof Error && (e.message === 'Unauthorized' || e.message === 'Account disabled')) {
      return NextResponse.json({ error: e.message }, { status: 401 })
    }
    console.error('GET /api/me/effective-permissions', e)
    return NextResponse.json({ error: 'Server error' }, { status: 500 })
  }
}
