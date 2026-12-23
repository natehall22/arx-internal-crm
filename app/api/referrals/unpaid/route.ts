import { NextResponse } from 'next/server'

import { CompanyLookupUnavailableError, requireAuthApi } from '@/lib/auth'
import { categoryScopeOf } from '@/lib/category-scope'
import { isSuperAdmin } from '@/lib/super-admin'
import { companyLookupUnavailableResponse } from '@/lib/supabase/company-unavailable-response'
import { orgDb } from '@/lib/supabase/org-db'
import { createServiceClient } from '@/lib/supabase/service'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { addDaysYmd } from '@/lib/service-plans'

export const dynamic = 'force-dynamic'

/** Matches the `p_days_threshold` default on `get_unpaid_referrals()`. */
const UNPAID_ALERT_DAYS = 7
/** Who gets the dashboard's "referral bonuses owed" alert (the list the alert always used, plus the owner). */
const ALERT_ROLES = new Set(['admin', 'owner', 'regional_manager', 'sales_manager', 'operations'])

/**
 * GET /api/referrals/unpaid — installed referrals whose bonus is still unpaid a week after install, for the dashboard alert.
 * Moved off the browser 2026-12-23 (the browser holds no database session, so the alert never showed). Anyone else gets an
 * empty list (the alert simply does not show), never an error.
 */
export async function GET() {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch (e) {
    if (e instanceof CompanyLookupUnavailableError) return companyLookupUnavailableResponse()
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const allowed = (ALERT_ROLES.has(String(profile.role)) || isSuperAdmin(profile as never)) && !categoryScopeOf(profile as never).limited
  if (!allowed) return NextResponse.json({ referrals: [] })

  const admin = createServiceClient()
  // Install dates are calendar days: count back from the company's today, not the UTC one.
  const cutoff = addDaysYmd(await orgTodayYmd(admin, profile.org_id), -UNPAID_ALERT_DAYS)
  const { data, error } = await orgDb(admin, profile.org_id)
    .from('referrals')
    .select('id, referrer_name, referred_name, bonus_amount, install_date, referrer_customer_id')
    .eq('status', 'installed')
    .is('paid_at', null)
    .not('install_date', 'is', null)
    .lte('install_date', cutoff)
    .order('install_date', { ascending: true })
  if (error) {
    console.error('GET /api/referrals/unpaid', error.message)
    return NextResponse.json({ error: 'Could not load referrals' }, { status: 500 })
  }
  return NextResponse.json({ referrals: data ?? [] })
}
