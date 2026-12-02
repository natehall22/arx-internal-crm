import { NextResponse } from 'next/server'

import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { partnerApiError, partnerRequestContext } from '@/lib/referral-partner-api'
import { loadReferredJobs } from '@/lib/referral-partner-stats'
import { daysUntilOpen, isOpeningSoon, type ReferralPartnerRow } from '@/lib/referral-partners'
import { monthPeriods, referredJobCounts } from '@/lib/referral-partner-tiles'

export const dynamic = 'force-dynamic'

/** The "My Partners" dashboard card: count, opening soon (with Log Touch), jobs this month. */
export async function GET() {
  try {
    const { supabase, userId, orgId } = await partnerRequestContext()
    const { data, error } = await supabase
      .from('referral_partners')
      .select('id, name, status, last_touched_at, type:referral_partner_types(id, name, inactivity_days)')
      .eq('org_id', orgId)
      .eq('assigned_user_id', userId)
    if (error) throw error
    const mine = (data ?? []) as unknown as Array<
      Pick<ReferralPartnerRow, 'id' | 'name' | 'status' | 'last_touched_at' | 'type'>
    >

    const now = new Date()
    const openingSoon = mine
      .filter((p) => isOpeningSoon(p, now))
      .map((p) => ({ id: p.id, name: p.name, days_until_open: daysUntilOpen(p, now) as number }))
      .sort((a, b) => a.days_until_open - b.days_until_open)

    const periods = monthPeriods(await loadOrgTimeZone(supabase, orgId))
    const { jobs } = await loadReferredJobs(supabase, orgId, mine.map((p) => p.id))
    const referred = referredJobCounts(jobs, periods)
    // Partners anyone may claim (the list's Open scope, company-wide). A failed count is null: the tile shows a dash, never a false 0.
    const { count: openCount, error: openError } = await supabase.from('referral_partners').select('id', { count: 'exact', head: true }).eq('org_id', orgId).eq('status', 'open')

    return NextResponse.json({
      assigned_count: mine.length,
      opening_soon: openingSoon.slice(0, 5),
      opening_soon_count: openingSoon.length,
      jobs_this_month: referred.thisMonth,
      jobs_prev_month_to_date: referred.prevToDate,
      open_count: openError ? null : openCount ?? 0,
    })
  } catch (error) {
    return partnerApiError(error, 'referral-partners summary')
  }
}
