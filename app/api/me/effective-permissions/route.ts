import { NextResponse } from 'next/server'

import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { mayOpenJobProfit } from '@/lib/job-profit-access'
import { mayOpenBills } from '@/lib/trade-bills-access'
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
import { orgTimeZone } from '@/lib/timezone'

export const dynamic = 'force-dynamic'

/** The caller's own company's chrome branding: name + logo hrefs (public logo route, dark variant for the dark nav). Not money, so every role gets it. */
function navBranding(orgId: string, name: string, row: OrgRow | null) {
  const org = { logo_url: row?.logo_url ?? null, settings: (row?.settings ?? null) as Record<string, unknown> | null }
  return { name, logoHref: orgLogoHref(orgId, org), logoDarkHref: orgLogoHref(orgId, org, { variant: 'dark' }) }
}

type OrgRow = { logo_url?: string | null; settings?: unknown; timezone?: unknown }

export async function GET() {
  try {
    const { authUser, profile } = await requireAuthApi()
    const admin = createServiceClient()

    // Every read starts at once (this runs on every page); only the two answers that need the permissions wait for them.
    const permsRead = resolveEffectivePermissionNames(admin, authUser.id, {
      role: profile.role as string,
      custom_role_id: profile.custom_role_id,
    })
    // The company row once: name logo, time zone and the settings the role-dashboard rule reads. A failed read = none of them.
    const orgRead: Promise<OrgRow | null> = Promise.resolve(admin.from('orgs').select('logo_url, settings, timezone').eq('id', profile.org_id).maybeSingle()).then(
      ({ data, error }) => {
        if (error) console.error('GET /api/me/effective-permissions: company row not readable', profile.org_id, error)
        return (data as OrgRow | null) ?? null
      },
      (e) => {
        console.error('GET /api/me/effective-permissions: company row not readable', profile.org_id, e)
        return null
      }
    )
    // Whether the New customer sheet may offer "Save builder" (the same rule the route enforces), so reps and field roles read "ask the office" instead of meeting a refusal.
    // Never fails the whole endpoint: a lookup problem answers false.
    const canAddCustomerRead = permsRead
      .then((perms) => resolveThreadViewer(admin, profile as never, perms)
        .then((v) => mayAddCustomerByHand(v, canEditCustomerRecordsFromPermissionNames(perms), profile.role as string)))
      .catch(() => false)
    // The menu's "Dashboard" for an ops-only person: only when role dashboards are on and they get the ops preset. Read only for
    // the operations role (nobody else's menu item depends on it); any failure answers false.
    const roleDashboardRead = profile.role === 'operations' && !isSuperAdmin(profile)
      ? Promise.all([permsRead, orgRead]).then(([perms, row]) => (row ? opsHasRoleDashboard(admin, profile as never, row.settings, perms) : false)).catch(() => false)
      : Promise.resolve(false)
    // The custom role's name words (the menu treats a custom role NAMED like a field role as one, lib/nav-context.ts). Nav read
    // these from the browser, which holds no database session, so they were always blank. Company-scoped; a failed read = none.
    const customRoleRead: Promise<{ name: string | null; display_name: string | null } | null> = profile.custom_role_id
      ? Promise.resolve(admin.from('custom_roles').select('name, display_name').eq('id', profile.custom_role_id as string).eq('org_id', profile.org_id as string).maybeSingle()).then(
          ({ data }) => {
            const cr = data as { name?: string | null; display_name?: string | null } | null
            return cr ? { name: cr.name ?? null, display_name: cr.display_name ?? null } : null
          },
          () => null
        )
      : Promise.resolve(null)

    const [perms, orgProfile, orgBrand, orgRow, canAddCustomer, roleDashboard, customRole] = await Promise.all([
      permsRead,
      loadOrgProfile(admin, profile.org_id),
      getOrgBrand(admin, profile.org_id),
      orgRead,
      canAddCustomerRead,
      roleDashboardRead,
      customRoleRead,
    ])

    const { fullAccess, permissionNames } = perms
    const documentBrand = brandDocument(orgBrand)
    const org = navBranding(profile.org_id as string, documentBrand.name, orgRow)
    const timeZone = orgTimeZone(orgRow?.timezone)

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
      flags: { timeZone, jobProfit: mayOpenJobProfit(profile as never, perms), bills: orgProfile.features.tradeBills && mayOpenBills(profile as never, perms).see, roleDashboard, payWeek: isPayWeekEnabled(), features: orgProfile.features, profile: clientOrgProfile(orgProfile), brand: { ...clientBrandNames(documentBrand), original: usesOriginalCompanyAssets(orgBrand) } },
    })
  } catch (e) {
    if (e instanceof Error && (e.message === 'Unauthorized' || e.message === 'Account disabled')) {
      return NextResponse.json({ error: e.message }, { status: 401 })
    }
    console.error('GET /api/me/effective-permissions', e)
    return NextResponse.json({ error: 'Server error' }, { status: 500 })
  }
}
