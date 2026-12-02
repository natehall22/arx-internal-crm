import { formatInTimeZone } from 'date-fns-tz'

import type { StatTile } from '@/components/ui/stat-tiles'

/** The company's calendar month, and the same stretch of last month, as 'YYYY-MM' + day-of-month (never the server's or the phone's clock). */
export function monthPeriods(timezone: string, now: Date = new Date()) {
  const ymd = formatInTimeZone(now, timezone, 'yyyy-MM-dd')
  const [y, m, d] = ymd.split('-').map(Number)
  const prev = m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 }
  const key = (yy: number, mm: number) => `${yy}-${String(mm).padStart(2, '0')}`
  return { thisMonth: key(y, m), prevMonth: key(prev.y, prev.m), day: d }
}

/** Jobs sold off partner referrals: this month so far, against last month through the same day of the month. `sale_date` is a calendar day (YYYY-MM-DD). */
export function referredJobCounts(jobs: ReadonlyArray<{ sale_date: string | null }>, p: ReturnType<typeof monthPeriods>) {
  let thisMonth = 0
  let prevToDate = 0
  for (const j of jobs) {
    const sd = j.sale_date
    if (!sd) continue
    if (sd.slice(0, 7) === p.thisMonth) thisMonth++
    else if (sd.slice(0, 7) === p.prevMonth && Number(sd.slice(8, 10)) <= p.day) prevToDate++
  }
  return { thisMonth, prevToDate }
}

export type PartnerSummary = { assigned_count: number; opening_soon_count: number; open_count: number | null; jobs_this_month: number; jobs_prev_month_to_date: number }

/**
 * The Referral Partners ticker. Counts of partners are the same rows the list's scopes hold (mine / opening soon / open); the jobs tile is
 * the summary's own count (the "My Partners" card). No dollars anywhere. `summary` null = could not load: dashes.
 * Only a person who can manage partners has a page that lists referred jobs, so only they get a link on that tile.
 */
export function partnerTiles(summary: PartnerSummary | null, canManage: boolean, base = '/referral-partners'): StatTile[] {
  const n = (v: number | null | undefined) => (summary ? v ?? null : null)
  return [
    { key: 'mine', label: 'Assigned to me', value: n(summary?.assigned_count), href: `${base}?scope=mine` },
    { key: 'opening', label: 'Opening soon', value: n(summary?.opening_soon_count), hint: 'mine, about to go open', tone: summary && summary.opening_soon_count > 0 ? 'warn' : undefined, href: `${base}?scope=opening` },
    { key: 'open', label: 'Open partners', value: n(summary?.open_count), hint: 'no one assigned', href: `${base}?scope=open` },
    { key: 'jobs', label: 'Jobs from my partners', value: n(summary?.jobs_this_month), hint: 'this month', compare: { current: n(summary?.jobs_this_month), previous: summary?.jobs_prev_month_to_date, vs: 'vs last month so far' }, href: canManage ? `${base}/manage` : undefined },
  ]
}

export const PARTNER_SCOPES = ['all', 'mine', 'opening', 'open'] as const
export type PartnerScope = (typeof PARTNER_SCOPES)[number]
export function partnerScopeFromParam(v: string | null | undefined): PartnerScope {
  return (PARTNER_SCOPES as readonly string[]).includes(v ?? '') ? (v as PartnerScope) : 'all'
}
