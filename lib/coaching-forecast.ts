/**
 * Team Coaching, one person's month (server only; app/api/coaching/forecast/route.ts is the gate and says who may ask and who sees
 * dollars). Sold and likely finish = `soldOutlook` over that person's own `rpt_sales` rows; rates = `learnFunnel` / `learnQuotes` over
 * their own records; counts = `coachingSeries`, the page's own. Nothing here is a second projection or a second way to count.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { readIncentiveGoals } from '@/lib/dashboard-role-loaders'
import { monthGoalsFromWeekly } from '@/lib/dashboard-roles'
import { loadCoachingData } from '@/lib/coaching-data'
import { coachStep, creditedHistory, type CoachForecast, type CoachPace } from '@/lib/coaching-step'
import { coachingSeries, isSetterLike, type CoachingCounts } from '@/lib/coaching-trend'
import { doorRepeatMinutes, loadBoardDoors, type BoardDoor } from '@/lib/door-counts'
import { averageSale, loadForecastShape, readCompany, yearOfDoors } from '@/lib/forecast-page'
import { learnFunnel, learnQuotes, quoteRecords, type LearnedStep, type LearnedStepKey } from '@/lib/goals-forecast'
import { SOLD_HISTORY_MS, buildForecastHistory, fetchSignedContracts, sitOutcomesOf, soldRowsOf } from '@/lib/goals-scorecard'
import { readOrgFeatureSettings } from '@/lib/org-features'
import { inspectionsSetLabel, resolveOrgProfile, sitsLabel } from '@/lib/org-profile'
import { addDaysYmd, daysBetweenYmd } from '@/lib/payroll-week-schedule'
import { periodSpan } from '@/lib/revenue-goal'
import { PACE_DAYS, lookBack, personFinishRefusal, soldOutlook } from '@/lib/sold-outlook'
import { orgDb } from '@/lib/supabase/org-db'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import { orgTimeZone, ymdInZone, zonedInstant } from '@/lib/timezone'

const YEAR = 365 * 86_400_000

type Person = { id: string; role: string }
/**
 * `others` = the rest of the people this viewer already coaches (null = every other person in the company; [] = they see only this
 * person, and get no team number at all). `dollars` = may this viewer see this person's sold dollars.
 */
export async function loadCoachForecast(admin: SupabaseClient, orgId: string, person: Person, view: { others: string[] | null; dollars: boolean }, now = new Date()): Promise<CoachForecast> {
  const db = orgDb(admin, orgId)
  const [{ settings, timezone }, features] = await Promise.all([readCompany(admin, orgId), readOrgFeatureSettings(admin, orgId)])
  const profile = resolveOrgProfile(features, features.entitlements)
  const zone = orgTimeZone(timezone)
  const today = ymdInZone(now, zone)
  const nowIso = now.toISOString()
  const yearAgo = new Date(now.getTime() - YEAR).toISOString()
  const kind = isSetterLike(person.role) ? 'setter' as const : 'closer' as const
  const shape = await loadForecastShape(admin, orgId, profile, now, yearOfDoors(admin, orgId, now, doorRepeatMinutes(settings)))
  // Only a setter is coached on doors, and only a company that knocks them has any.
  const withDoors = shape === 'field' && kind === 'setter' && profile.features.canvassing
  const byQuote = shape === 'quotes' && kind === 'closer'
  const sitSet = sitOutcomesOf(settings)

  const salesRead = fetchSignedContracts(admin, orgId, new Date(now.getTime() - SOLD_HISTORY_MS).toISOString(), nowIso)
  type Quote = { id: string; opportunity_id: string | null; status: string | null; sent_at: string | null; accepted_at: string | null; created_by: string | null }
  const month = periodSpan('month', today)
  const [data, sales, doors, history, quotes, owners, roles, goalRows] = await Promise.all([
    loadCoachingData(admin, orgId, [person.id], sitSet, yearAgo, nowIso),
    salesRead,
    withDoors ? loadBoardDoors(admin, orgId, { start: yearAgo, end: nowIso }, { repeatMinutes: doorRepeatMinutes(settings) }) : [] as BoardDoor[],
    shape === 'field' ? buildForecastHistory(admin, orgId, yearAgo, nowIso, sitSet, { payments: false, reads: { doors: Promise.resolve([]), contracts: salesRead } }) : null,
    byQuote ? fetchSupabaseAllPages<Quote>((a, b) => db.from('proposals').select('id, opportunity_id, status, sent_at, accepted_at, created_by').order('id').range(a, b)) : [] as Quote[],
    byQuote ? fetchSupabaseAllPages<{ id: string; owner_user_id: string | null }>((a, b) => db.from('opportunities').select('id, owner_user_id').order('id').range(a, b)) : [],
    view.others?.length === 0 ? [] : fetchSupabaseAllPages<Person>((a, b) => db.from('users').select('id, role').order('id').range(a, b)),
    // Their own goal in Sisu, by the day it was in effect: the same reading as their Dashboard goal card.
    kind === 'closer' ? readIncentiveGoals(admin, orgId, month.start, month.end, [person.id]) : [],
  ])

  // ── The counts, by the page's own rule: this month, and the last 90 days against the time before. ──
  const at = (day: string) => zonedInstant(day, '00:00', zone)
  const recentFrom = addDaysYmd(today, 1 - PACE_DAYS)
  const recentStart = at(recentFrom)
  const series = coachingSeries([person], data, [
    { label: 'month', start: at(month.start), end: now },
    { label: 'recent', start: recentStart, end: now },
    { label: 'before', start: new Date(yearAgo), end: new Date(recentStart.getTime() - 1) },
  ]).buckets
  const counts = (i: number): CoachingCounts => { const { sets, booked, sits, sales: sold } = series[i]; return { sets, booked, sits, sales: sold } }

  // A quote belongs to whoever has the deal (the person its sale would be credited to), else whoever wrote it.
  const ownerOf = new Map(owners.map((o) => [o.id, o.owner_user_id]))
  const quotesOf = (people: ReadonlySet<string>) => quoteRecords(quotes.filter((q) => { const id = (q.opportunity_id ? ownerOf.get(q.opportunity_id) : null) ?? q.created_by; return !!id && people.has(id) }), nowIso)
  const self = new Set([person.id])
  const myQuotes = byQuote ? quotesOf(self).filter((q) => q.at >= yearAgo) : []
  const quotesIn = (from: number, to: number) => myQuotes.filter((q) => { const t = Date.parse(q.at); return t >= from && t < to }).length

  // ── The rates: theirs, and the rest of the team's (people who do the same work). ──
  const inTeam = view.others === null ? null : new Set(view.others)
  const team = new Set(roles.filter((r) => r.id !== person.id && isSetterLike(r.role) === (kind === 'setter') && (!inTeam || inTeam.has(r.id))).map((r) => r.id))
  const learn = (people: ReadonlySet<string>): LearnedStep[] => {
    if (byQuote) return [learnQuotes(quotesOf(people), now, [])]
    if (!history) return []
    const steps = learnFunnel(creditedHistory(history, people, kind, doors), now, []).steps
    return steps.filter((s) => (kind === 'setter' ? s.key === 'setToSit' || (withDoors && s.key === 'doorToSet') : s.key === 'setToSit' || s.key === 'sitToSale'))
  }
  const steps = learn(self)

  // ── How far back this person's own records go: a new person has no "before" to fall behind. ──
  const firstAt = [...data.appts.map((a) => a.created_at), ...data.sits.filter((s) => (kind === 'setter' ? s.setter_user_id : s.owner_user_id) === person.id).map((s) => s.at), ...data.sales.filter((s) => (kind === 'setter' ? s.setter_user_id : s.owner_user_id) === person.id).map((s) => s.at), ...myQuotes.map((q) => q.at)].filter((x): x is string => !!x).sort()[0]
  const firstDay = firstAt ? ymdInZone(new Date(firstAt), zone) : null
  const recentDays = firstDay && firstDay > recentFrom ? daysBetweenYmd(firstDay, today) + 1 : PACE_DAYS
  const beforeDays = firstDay && firstDay < recentFrom ? daysBetweenYmd(firstDay, recentFrom) : 0
  const volume = byQuote ? 'quotes' as const : kind === 'setter' ? 'sets' as const : 'sits' as const
  const pace: CoachPace = volume === 'quotes'
    ? { recent: quotesIn(recentStart.getTime(), now.getTime()), recentDays, before: quotesIn(0, recentStart.getTime()), beforeDays }
    : { recent: series[1][volume], recentDays, before: series[2][volume], beforeDays }

  // ── Dollars: a closer's own sales only, and only for a viewer who may see them. ──
  const rows = soldRowsOf(sales.filter((r) => kind === 'closer' && r.closer_user_id === person.id), zone)
  const outlook = soldOutlook(rows, { start: month.start, end: month.end, today })
  const tested = outlook.likely === null ? null : lookBack(rows, today, outlook.daysLeft + 1)
  const refusal = outlook.likely === null ? outlook.why : personFinishRefusal(tested)
  const average = averageSale(rows, today, [])
  const dollars = view.dollars && kind === 'closer'
  const goal = monthGoalsFromWeekly(goalRows, month.start, self)
  const entered: Partial<Record<LearnedStepKey, number>> = {
    doorToSet: doors.filter((d) => d.user_id === person.id && Date.parse(d.at) >= recentStart.getTime()).length,
    setToSit: series[1].booked, sitToSale: series[1].sits, quoteToSale: volume === 'quotes' ? pace.recent : 0,
  }
  return {
    kind, shape,
    words: profile.id === 'roofing' ? { sets: 'Sets', sits: 'Sits' } : { sets: inspectionsSetLabel(profile), sits: sitsLabel(profile) },
    month: { label: month.label, daysLeft: outlook.daysLeft, counts: counts(0), quotes: volume === 'quotes' ? quotesIn(at(month.start).getTime(), now.getTime()) : 0 },
    lately: { days: recentDays, counts: counts(1), quotes: volume === 'quotes' ? pace.recent : 0 },
    sold: !dollars ? null : { soFar: outlook.soFar, likely: refusal ? null : outlook.likely, low: refusal ? null : outlook.low, high: refusal ? null : outlook.high, why: refusal, tested: refusal || !tested ? null : { months: tested.months, averageMiss: tested.averageMiss } },
    step: coachStep({ kind, steps, team: team.size ? learn(team) : null, entered, pace: { key: volume, ...pace }, averageSale: dollars && average.days !== null ? average.value : null }),
    thin: steps.filter((s) => s.rate === null).map((s) => ({ key: s.key, sample: s.sample })),
    empty: !firstAt,
    goal: goal.sales || (dollars && goal.dollars) ? { sales: goal.sales, dollars: dollars ? goal.dollars : null } : null,
  }
}
