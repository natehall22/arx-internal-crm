/**
 * Team Coaching, one person's month (server only; app/api/coaching/forecast/route.ts is the gate and says who may ask and who sees
 * dollars). Sold and likely finish = `soldOutlook` over that person's own `rpt_sales` rows; rates = `learnFunnel` / `learnQuotes` over
 * their own records; counts = `coachingSeries`, the page's own. Nothing here is a second projection or a second way to count.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { readIncentiveGoals } from '@/lib/dashboard-role-loaders'
import { monthGoalsFromWeekly } from '@/lib/dashboard-roles'
import { loadCoachingData, loadSitsAndSales } from '@/lib/coaching-data'
import { MIN_EACH, MIN_TEAM, coachStep, creditedHistory, fewerThanTeam, type CoachForecast } from '@/lib/coaching-step'
import { coachingSeries, isSetterLike, type CoachingCounts } from '@/lib/coaching-trend'
import { doorRepeatMinutes, loadBoardDoors, type BoardDoor } from '@/lib/door-counts'
import { averageSale, loadForecastShape, readCompany, yearOfDoors } from '@/lib/forecast-page'
import { learnFunnel, learnQuotes, quoteRecords, type Credited, type LearnedStep, type LearnedStepKey } from '@/lib/goals-forecast'
import { SOLD_HISTORY_MS, buildForecastHistory, fetchSignedContracts, sitOutcomesOf, soldRowsOf } from '@/lib/goals-scorecard'
import { countsAsInspectionSet } from '@/lib/inspection-set-metrics'
import { readOrgFeatureSettings } from '@/lib/org-features'
import { inspectionsSetLabel, resolveOrgProfile, sitsLabel, t } from '@/lib/org-profile'
import { addDaysYmd, daysBetweenYmd } from '@/lib/payroll-week-schedule'
import { workdays } from '@/lib/forecast-plan'
import { addGoalMonths } from '@/lib/goals-period'
import { SOFT_WASH_SALE_TYPE, saleKeyOf } from '@/lib/reporting/period-metrics'
import { lastDayOf, monthName, periodSpan } from '@/lib/revenue-goal'
import { PACE_DAYS, lookBack, personFinishRefusal, soldOutlook } from '@/lib/sold-outlook'
import { orgDb } from '@/lib/supabase/org-db'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import { orgTimeZone, ymdInZone, zonedInstant } from '@/lib/timezone'

const YEAR = 365 * 86_400_000
const KEEP_MS = 10 * 60_000

type Person = { id: string; role: string }
/**
 * `others` = the rest of the people on this viewer's own page (`shownMembers`; [] = they see only this person, and get no team number at
 * all). `dollars` = may this viewer see this person's sold dollars.
 */
export async function loadCoachForecast(admin: SupabaseClient, orgId: string, person: Person, view: { others: Person[]; dollars: boolean }, now = new Date()): Promise<CoachForecast> {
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

  // The rest of the team = those who do the same work.
  const mates = view.others.filter((o) => o.id !== person.id && isSetterLike(o.role) === (kind === 'setter'))
  const salesRead = fetchSignedContracts(admin, orgId, new Date(now.getTime() - SOLD_HISTORY_MS).toISOString(), nowIso)
  type Quote = { id: string; opportunity_id: string | null; status: string | null; sent_at: string | null; accepted_at: string | null; created_by: string | null }
  const month = periodSpan('month', today)
  // The sits are read once, for the counts and the rates alike.
  const historyRead = shape === 'field' ? buildForecastHistory(admin, orgId, yearAgo, nowIso, sitSet, { payments: false, reads: { doors: Promise.resolve([]), contracts: salesRead } }) : null
  const [data, sales, doors, history, quotes, owners, goalRows] = await Promise.all([
    loadCoachingData(admin, orgId, [person.id, ...mates.map((m) => m.id)], (historyRead ?? loadSitsAndSales(admin, orgId, sitSet, yearAgo, nowIso)).then((h) => h.sits), yearAgo, nowIso),
    salesRead,
    withDoors ? loadBoardDoors(admin, orgId, { start: yearAgo, end: nowIso }, { repeatMinutes: doorRepeatMinutes(settings) }) : [] as BoardDoor[],
    historyRead,
    byQuote ? fetchSupabaseAllPages<Quote>((a, b) => db.from('proposals').select('id, opportunity_id, status, sent_at, accepted_at, created_by').order('id').range(a, b)) : [] as Quote[],
    byQuote ? fetchSupabaseAllPages<{ id: string; owner_user_id: string | null }>((a, b) => db.from('opportunities').select('id, owner_user_id').order('id').range(a, b)) : [],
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
  const quoteOwner = (q: Quote) => (q.opportunity_id ? ownerOf.get(q.opportunity_id) : null) ?? q.created_by
  const quotesOf = (people: ReadonlySet<string>) => quoteRecords(quotes.filter((q) => people.has(quoteOwner(q) ?? '')), nowIso)
  const self = new Set([person.id])
  const myQuotes = byQuote ? quotesOf(self).filter((q) => q.at >= yearAgo) : []
  const quotesIn = (from: number, to: number) => myQuotes.filter((q) => { const t = Date.parse(q.at); return t >= from && t < to }).length

  // ── The rates: theirs, and the rest of the team's (people who do the same work). ──
  const team = new Set(mates.map((m) => m.id))
  const teamQuotes = byQuote ? quotes.filter((q) => team.has(quoteOwner(q) ?? '')) : []
  // "The team" is people with a few records each in that very step, never one person under another name.
  const credit = (c: Credited) => (kind === 'setter' ? c.setterId : c.closerId) ?? ''
  const doing: Record<LearnedStepKey, (string | null)[]> = { doorToSet: doors.map((d) => d.user_id), setToSit: history?.sets.map(credit) ?? [], sitToSale: history?.sits.map(credit) ?? [], quoteToSale: teamQuotes.map(quoteOwner) }
  const isTeam = (k: LearnedStepKey) => {
    const each = new Map<string, number>()
    for (const id of doing[k]) if (id && team.has(id)) each.set(id, (each.get(id) ?? 0) + 1)
    return Array.from(each.values()).filter((n) => n >= MIN_EACH).length >= MIN_TEAM
  }
  const learn = (people: ReadonlySet<string>): LearnedStep[] => {
    if (byQuote) return [learnQuotes(quotesOf(people), now, [])]
    if (!history) return []
    return learnFunnel(creditedHistory(history, people, kind, doors), now, []).steps
  }
  /** The steps this person is coached on; the others only serve to work a goal back. */
  const coached = (all: LearnedStep[]) => all.filter((s) => byQuote || (kind === 'setter' ? s.key === 'setToSit' || (withDoors && s.key === 'doorToSet') : s.key === 'setToSit' || s.key === 'sitToSale'))
  const known = learn(self)
  const steps = coached(known)

  // ── How far back this person's own records go: a new person has no "before" to fall behind. ──
  const theirs = (x: { setter_user_id: string | null; owner_user_id: string | null }) => (kind === 'setter' ? x.setter_user_id : x.owner_user_id) === person.id
  const firstAt = [
    ...data.appts.filter((a) => a.canvasser_user_id === person.id || a.closer_user_id === person.id).map((a) => a.created_at),
    ...data.sits.filter(theirs).map((x) => x.at), ...data.sales.filter(theirs).map((x) => x.at), ...myQuotes.map((q) => q.at), ...doors.filter((d) => d.user_id === person.id).map((d) => d.at),
  ].flatMap((x) => (x ? [Date.parse(x)] : [])).reduce<number | null>((m, t) => (m === null || t < m ? t : m), null)
  const firstDay = firstAt === null ? null : ymdInZone(new Date(firstAt), zone)
  const recentDays = firstDay && firstDay > recentFrom ? daysBetweenYmd(firstDay, today) + 1 : PACE_DAYS
  const beforeDays = firstDay && firstDay < recentFrom ? daysBetweenYmd(firstDay, recentFrom) : 0

  // ── Did their work fall more than the team's over the same days (since their own first day)? ──
  const own = byQuote ? { recent: quotesIn(recentStart.getTime(), now.getTime()), before: quotesIn(0, recentStart.getTime()) }
    : kind === 'setter' ? { recent: series[1].sets, before: series[2].sets } : { recent: series[1].booked, before: series[2].booked }
  const [from, cut] = [firstAt ?? now.getTime(), recentStart.getTime()]
  const mateEvents = byQuote ? teamQuotes.flatMap((q) => quoteRecords([q], nowIso).map((x) => ({ id: quoteOwner(q)!, t: Date.parse(x.at) })))
    : data.appts.filter(countsAsInspectionSet).map((a) => ({ id: (kind === 'setter' ? a.canvasser_user_id : a.closer_user_id) ?? '', t: Date.parse(a.created_at) }))
  const fewer = fewerThanTeam({ ...own, recentDays, beforeDays }, mateEvents.filter((e) => team.has(e.id) && e.t >= from), cut)

  // ── What a goal is worked back with: how far a month can get on counts, their best month, and sales no sit of this month explains. ──
  const goalDays = (kind === 'setter' ? data.appts.filter((a) => countsAsInspectionSet(a) && a.canvasser_user_id === person.id).map((a) => a.created_at) : data.sales.filter(theirs).map((x) => x.at))
    .flatMap((x) => (x ? [{ day: ymdInZone(new Date(x), zone), amount: 1, sale: true }] : []))
  const countOutlook = soldOutlook(goalDays, { start: month.start, end: month.end, today })
  const countEarned = countOutlook.likely !== null && personFinishRefusal(lookBack(goalDays, today, countOutlook.daysLeft + 1)) === null
  const nextMonth = addGoalMonths(month.months[0], 1)
  const past = Array.from({ length: 11 }, (_, i) => addGoalMonths(month.months[0], -1 - i))
  const pastCounts = coachingSeries([person], data, past.map((m) => ({ label: monthName(m).split(' ')[0], start: at(`${m}-01`), end: new Date(at(`${addGoalMonths(m, 1)}-01`).getTime() - 1) }))).buckets
  const best: CoachForecast['best'] = {}
  for (const [i, b] of Array.from(pastCounts.entries())) {
    const quoted = byQuote ? quotesIn(at(`${past[i]}-01`).getTime(), at(`${addGoalMonths(past[i], 1)}-01`).getTime()) : 0
    for (const [k, v] of [['sets', b.sets], ['sits', b.sits], ['quotes', quoted]] as const) if (v > (best[k]?.count ?? 0)) best[k] = { count: v, label: b.label }
  }
  const satAt = new Map((history?.sits ?? []).map((x) => [x.opportunityId, Date.parse(x.at)]))
  const monthStart = at(month.start).getTime()
  const closeDays = known.find((x) => x.key === 'sitToSale')?.days ?? null
  const closeFrom = now.getTime() - (closeDays ?? 365) * 86_400_000
  let salesNoSit = 0
  const seen = new Set<string>()
  const oddSales = { noResult: 0, earlier: 0 }
  for (const r of history ? sales : []) {
    // A soft wash sold at the door has no inspection to save.
    const key = r.agreement_type === SOFT_WASH_SALE_TYPE ? null : saleKeyOf({ ...r, contract_id: r.id })
    if (!key || seen.has(key) || (kind === 'setter' ? r.setter_user_id : r.closer_user_id) !== person.id) continue
    seen.add(key)
    const sat = r.opportunity_id ? satAt.get(r.opportunity_id) : undefined
    const signed = Date.parse(r.customer_signed_at)
    if (sat === undefined && signed >= closeFrom) salesNoSit++
    if (signed < monthStart) continue
    if (sat === undefined) oddSales.noResult++
    else if (sat < monthStart) oddSales.earlier++
  }

  // ── Dollars: a closer's own sales only, and only for a viewer who may see them. ──
  const rows = soldRowsOf(sales.filter((r) => kind === 'closer' && r.closer_user_id === person.id), zone)
  const outlook = soldOutlook(rows, { start: month.start, end: month.end, today })
  const tested = outlook.likely === null ? null : lookBack(rows, today, outlook.daysLeft + 1)
  const refusal = outlook.likely === null ? outlook.why : personFinishRefusal(tested)
  const average = averageSale(rows, today, [])
  const dollars = view.dollars && kind === 'closer'
  const goal = monthGoalsFromWeekly(goalRows, month.start, self)
  // By their own time: someone here for 30 days is not divided by 90.
  const monthly = (n: number) => (n / recentDays) * 30
  const perMonth: Partial<Record<LearnedStepKey, number>> = {
    doorToSet: monthly(doors.filter((d) => d.user_id === person.id && Date.parse(d.at) >= cut).length),
    setToSit: monthly(series[1].booked), sitToSale: monthly(series[1].sits), quoteToSale: byQuote ? monthly(own.recent) : 0,
  }
  const answer = coachStep({ kind, steps, team: team.size >= MIN_TEAM ? coached(learn(team)).filter((x) => isTeam(x.key)) : [], perMonth, averageSale: dollars && average.days !== null ? average.value : null })
  return {
    kind, shape,
    words: { ...(profile.id === 'roofing' ? { sets: 'Sets', sits: 'Sits' } : { sets: inspectionsSetLabel(profile), sits: sitsLabel(profile) }), visits: `${t(profile, 'inspection')}s` },
    month: { label: month.label, daysLeft: outlook.daysLeft, workdays: workdays(addDaysYmd(today, 1), month.end), counts: counts(0), quotes: byQuote ? quotesIn(at(month.start).getTime(), now.getTime()) : 0 },
    next: { label: monthName(nextMonth), workdays: workdays(`${nextMonth}-01`, lastDayOf(nextMonth)) },
    lately: { days: recentDays, counts: counts(1), quotes: byQuote ? own.recent : 0, doors: doors.filter((d) => d.user_id === person.id && Date.parse(d.at) >= cut).length },
    rates: Object.fromEntries(known.map((x) => [x.key, { rate: x.rate, sample: x.sample }])),
    outlook: { likely: countEarned ? countOutlook.likely : null, high: countEarned ? countOutlook.high : null, bestStretch: countOutlook.bestStretch },
    best, oddSales, salesNoSit,
    sold: !dollars ? null : { soFar: outlook.soFar, likely: refusal ? null : outlook.likely, low: refusal ? null : outlook.low, high: refusal ? null : outlook.high, bestStretch: outlook.bestStretch, why: refusal, tested: refusal || !tested ? null : { months: tested.months, averageMiss: tested.averageMiss } },
    ...answer,
    fewer,
    // Someone who knocks no doors is not short of doors.
    thin: steps.filter((s) => s.rate === null && !(s.key === 'doorToSet' && s.sample === 0)).map((s) => ({ key: s.key, sample: s.sample })),
    freshForMs: Math.min(KEEP_MS, at(addDaysYmd(today, 1)).getTime() - now.getTime()),
    empty: firstAt === null,
    goal: goal.sales || (dollars && goal.dollars) ? { sales: goal.sales, dollars: dollars ? goal.dollars : null } : null,
  }
}
