import { NextResponse } from 'next/server'

import { CompanyLookupUnavailableError, requireAuthApi } from '@/lib/auth'
import { companyLookupUnavailableResponse } from '@/lib/supabase/company-unavailable-response'
import { orgDb } from '@/lib/supabase/org-db'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * GET /api/commissions/mine?since=YYYY-MM-DD — the signed-in person's OWN commission rows for the dashboard commission card:
 * the company's commission period settings, their 5 newest rows and this year's rows (amount, status, period). Only rows
 * where user_id is the caller, in the caller's company. Moved off the browser 2026-12-23 (the browser holds no database session,
 * so the card never left its loading state).
 */
export async function GET(req: Request) {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch (e) {
    if (e instanceof CompanyLookupUnavailableError) return companyLookupUnavailableResponse()
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const since = new URL(req.url).searchParams.get('since') ?? ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) return NextResponse.json({ error: 'since must be a date' }, { status: 400 })

  const admin = createServiceClient()
  const db = orgDb(admin, profile.org_id)
  try {
    const [orgRes, recentRes, yearRes] = await Promise.all([
      admin.from('orgs').select('commission:settings->commission').eq('id', profile.org_id).maybeSingle(),
      db
        .from('commissions')
        .select('*, projects(address_text), opportunities(address_text)')
        .eq('user_id', profile.id)
        .order('created_at', { ascending: false })
        .limit(5),
      db.from('commissions').select('total_amount, commissionable_amount, status, commission_period').eq('user_id', profile.id).gte('commission_period', since),
    ])
    if (recentRes.error || yearRes.error) throw recentRes.error || yearRes.error
    const commission = (orgRes.data as { commission?: unknown } | null)?.commission
    return NextResponse.json({
      role: profile.role,
      settings: commission && typeof commission === 'object' ? commission : null,
      recent: recentRes.data ?? [],
      year: yearRes.data ?? [],
    })
  } catch (e) {
    console.error('GET /api/commissions/mine', e)
    return NextResponse.json({ error: 'Could not load commissions' }, { status: 500 })
  }
}
