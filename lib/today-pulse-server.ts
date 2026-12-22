/**
 * Operations pulse, longer ranges (Week / Month / Quarter / Year, 2026-12-22): today's view is drawn by the page; these load when the
 * person taps a range (GET /api/today/pulse), so Today never reads a year of work on open. Same reader as Today's crews
 * (`loadCrewWork`, visits as thin rows), same audience as the card (owners and office; never field roles, never a work-category-limited
 * person: the schedule is company-wide). Company time zone. No money.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { categoryScopeOf } from '@/lib/category-scope'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { loadCrewDayHours } from '@/lib/crew-day-db'
import { cardsForViewer } from '@/lib/dashboard-cards'
import { resolveDashboardViewer } from '@/lib/dashboard-cards-server'
import { loadOrgProfile } from '@/lib/org-profile'
import { ymdInZone } from '@/lib/service-plans'
import { crewRangeView, loadCrewWork, type CrewRangeRow, type PulseCounts } from '@/lib/today-crews'
import { rangeSpan, spanLabel, type TodayRange } from '@/lib/today-ranges'

export type PulseRange = Exclude<TodayRange, 'today'>
export type PulseRangeData = { range: PulseRange; rangeLabel: string; counts: PulseCounts; total: number; crews: CrewRangeRow[]; dayHours: number }

type Profile = Parameters<typeof resolveDashboardViewer>[1] & { category_limit?: unknown }

/** May this person see the Operations pulse? The card's own rule (audience, features) and the company-wide fence. */
export async function mayViewPulse(admin: SupabaseClient, profile: Profile): Promise<boolean> {
  if (categoryScopeOf(profile as never).limited) return false
  const [viewer, orgProfile] = await Promise.all([resolveDashboardViewer(admin, profile), loadOrgProfile(admin, profile.org_id)])
  return cardsForViewer([{ key: 'operations-pulse', goal: null }], viewer, orgProfile.features).length > 0
}

/** One range of the pulse for this person, or null when they may not see it. Throws on a failed read. */
export async function loadPulseRange(admin: SupabaseClient, profile: Profile, range: PulseRange, now = new Date()): Promise<PulseRangeData | null> {
  if (!(await mayViewPulse(admin, profile))) return null
  const [timeZone, orgProfile, dayHours] = await Promise.all([loadOrgTimeZone(admin, profile.org_id), loadOrgProfile(admin, profile.org_id), loadCrewDayHours(admin, profile.org_id)])
  const span = rangeSpan(range, ymdInZone(now, timeZone))
  const items = await loadCrewWork(admin, profile.org_id, { servicePlans: orgProfile.features.servicePlans === true }, { from: span.start, to: span.end }, { thinVisits: true })
  return { range, rangeLabel: spanLabel(span), dayHours, ...crewRangeView(items, span, dayHours) }
}
