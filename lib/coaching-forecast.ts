/**
 * Team Coaching, one person's month (server only; app/api/coaching/forecast/route.ts is the gate and says who may ask and who sees
 * dollars). Sold and likely finish = `soldOutlook` over that person's own `rpt_sales` rows; rates = `learnFunnel` / `learnQuotes` over
 * their own records; counts = `coachingSeries`, the page's own. Nothing here is a second projection or a second way to count.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { readIncentiveGoals } from '@/lib/dashboard-role-loaders'
import { monthGoalsFromWeekly, weeklyInspectionsGoal } from '@/lib/dashboard-roles'
import { loadCoachingData, loadSitsAndSales } from '@/lib/coaching-data'
import { judge, unsavedOf } from '@/lib/coaching-judge'
import { quoteReader, sentQuotes } from '@/lib/coaching-quotes'
import { MIN_EACH, MIN_TEAM, coachStep, creditedHistory, fewerThanTeam, type CoachForecast } from '@/lib/coaching-step'
import { coachingSeries, type CoachingCounts } from '@/lib/coaching-trend'
import { doorRepeatMinutes, loadBoardDoors, type BoardDoor } from '@/lib/door-counts'
import { averageSale, loadForecastShape, readCompany, yearOfDoors } from '@/lib/forecast-page'
import type { CloseRate } from '@/lib/coaching-rate'
import { learnFunnel, learnQuotes, quoteRecords, type ForecastHistory } from '@/lib/goals-forecast'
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
import { orgTimeZone, ymdInZone, zonedInstant } from '@/lib/timezone'

const YEAR = 365 * 86_400_000
/** Fewer sales than this say nothing about how someone sells. */
const MIN_NO_SIT_SALES = 3

const KEEP_MS = 10 * 60_000

type Person = { id: string; setter: boolean }
const ids = (people: readonly Person[]) => people.map((p) => p.id)

/**
 * What the people's answers are read from, once: a year of the company's records, by the readers the page already uses. `ask` = who an answer
 * will be made for, `others` = the rest of the viewer's page, `whole` = the viewer coaches the company: every inspection, also of someone who left.
 */
export async function loadCoachRecords(admin: SupabaseClient, orgId: string, ask: readonly Person[], others: readonly Person[], now = new Date(), whole = false) {
  const [{ settings, timezone }, features] = await Promise.all([readCompany(admin, orgId), readOrgFeatureSettings(admin, orgId)])
  const profile = resolveOrgProfile(features, features.entitlements)
  const zone = orgTimeZone(timezone)
  const nowIso = now.toISOString()
  const yearAgo = new Date(now.getTime() - YEAR).toISOString()
  const shape = await loadForecastShape(admin, orgId, profile, now, yearOfDoors(admin, orgId, now, doorRepeatMinutes(settings)))
  // Only a setter is coached on doors, and only a company that knocks them has any.
  const knocks = shape === 'field' && profile.features.canvassing
  const byQuotes = shape === 'quotes'
  const sitSet = sitOutcomesOf(settings)
  const month = periodSpan('month', ymdInZone(now, zone))
  const salesRead = fetchSignedContracts(admin, orgId, new Date(now.getTime() - SOLD_HISTORY_MS).toISOString(), nowIso)
  // The sits are read once, for the counts and the rates alike.
  const historyRead = shape === 'field' ? buildForecastHistory(admin, orgId, yearAgo, nowIso, sitSet, { payments: false, reads: { doors: Promise.resolve([]), contracts: salesRead } }) : null
  const matchedRead: Promise<Pick<ForecastHistory, 'sits' | 'sales'>> = historyRead ?? loadSitsAndSales(admin, orgId, sitSet, yearAgo, nowIso)
  const doorsRead = (userId?: string) => loadBoardDoors(admin, orgId, { start: yearAgo, end: nowIso }, { repeatMinutes: doorRepeatMinutes(settings), userId })
  const setters = ask.some((p) => p.setter)
  const [data, sales, everyDoor, history, matched, goalRows] = await Promise.all([
    loadCoachingData(admin, orgId, whole ? null : ids([...ask, ...others]), matchedRead.then((h) => h.sits), yearAgo, nowIso),
    salesRead,
    knocks && setters ? doorsRead() : null,
    historyRead,
    matchedRead,
    // Their own goal in Sisu, by the day it was in effect: the same reading as their Dashboard goal card.
    readIncentiveGoals(admin, orgId, month.start, month.end, ids(ask)),
  ])
  const without = history ? ask.filter((p) => sellsWithoutSits(p, sales, history, now)) : []
  const [{ quotes, ownerOf }, doors] = await Promise.all([
    byQuotes || without.length ? quoteReader(admin, orgId) : { quotes: [], ownerOf: () => null } as Awaited<ReturnType<typeof quoteReader>>,
    everyDoor ?? (knocks && without.length ? doorsRead(without.length === 1 ? without[0].id : undefined) : [] as BoardDoor[]),
  ])
  return { profile, zone, now, shape, knocks, month, data, sales, history, matched, goalRows, quotes, ownerOf, doors, without: new Set(ids(without)) }
}
export type CoachRecords = Awaited<ReturnType<typeof loadCoachRecords>>

type Contracts = Awaited<ReturnType<typeof fetchSignedContracts>>
/** Their sales, each once, and the sit it came from. */
function salesAndSits(person: Person, sales: Contracts, history: Pick<ForecastHistory, 'sits'> | null) {
  const satAt = new Map((history?.sits ?? []).map((x) => [x.opportunityId, Date.parse(x.at)]))
  const out: { signed: number; sat: number | undefined; deal: string | null }[] = []
  const seen = new Set<string>()
  for (const r of history ? sales : []) {
    // A soft wash sold at the door has no inspection to save.
    const key = r.agreement_type === SOFT_WASH_SALE_TYPE ? null : saleKeyOf({ ...r, contract_id: r.id })
    if (!key || seen.has(key) || (person.setter ? r.setter_user_id : r.closer_user_id) !== person.id) continue
    seen.add(key)
    out.push({ signed: Date.parse(r.customer_signed_at), sat: r.opportunity_id ? satAt.get(r.opportunity_id) : undefined, deal: r.opportunity_id })
  }
  return out
}
/**
 * Someone who sells without inspections (their own self-generated work): no close rate, and most of their recent sales have no sit saved.
 * Read from their records, never a setting. Judged on the last half year, or on the year when that holds too few sales.
 */
function sellsWithoutSits(person: Person, sales: Contracts, history: ForecastHistory, now: Date): boolean {
  if (person.setter) return false
  const all = salesAndSits(person, sales, history)
  const lately = all.filter((s) => s.signed >= now.getTime() - 180 * 86_400_000)
  const judged = lately.length >= MIN_NO_SIT_SALES ? lately : all.filter((s) => s.signed >= now.getTime() - YEAR)
  return judged.length >= MIN_NO_SIT_SALES && judged.filter((s) => s.sat === undefined).length * 2 > judged.length
    && learnFunnel(creditedHistory(history, new Set([person.id]), 'closer', []), now, []).steps.find((x) => x.key === 'sitToSale')?.rate === null
}

/** The quotes these people sent in the last year at a company that sells by quote (null = the whole company's), and how many of those old enough get approved. */
export function quotesSentBy(r: CoachRecords, people: readonly Person[] | null): { at: number[]; approved: CloseRate } {
  const whose = people && new Set(ids(people))
  const sent = quoteRecords(whose ? r.quotes.filter((q) => whose.has(r.ownerOf(q) ?? '')) : r.quotes, r.now.toISOString())
  const { rate, sample, days } = learnQuotes(sent, r.now, [])
  return { at: sent.map((q) => Date.parse(q.at)), approved: { rate, sample, days } }
}

/**
 * `others` = the rest of the people on this viewer's own page (`shownMembers`; [] = they see only this person, and get no team number at
 * all). `dollars` = may this viewer see this person's sold dollars.
 */
export async function loadCoachForecast(admin: SupabaseClient, orgId: string, person: Person, view: { others: Person[]; dollars: boolean }, now = new Date()): Promise<CoachForecast> {
  return coachForecast(await loadCoachRecords(admin, orgId, [person], view.others.filter((o) => o.setter === person.setter), now), person, view)
}

/** One person's whole answer: their card, and the table's "Work on" (`workOn`). Pure. */
export function coachForecast(r: CoachRecords, person: Person, view: { others: readonly Person[]; dollars: boolean }): CoachForecast {
  const { profile, zone, now, shape, month, data, sales, history, goalRows, quotes, ownerOf: quoteOwner } = r
  const today = ymdInZone(now, zone)
  const nowIso = now.toISOString()
  const yearAgo = new Date(now.getTime() - YEAR).toISOString()
  const kind = person.setter ? 'setter' as const : 'closer' as const
  const withDoors = r.knocks && kind === 'setter'
  const quoteCompany = shape === 'quotes' && kind === 'closer'
  const noSits = r.without.has(person.id)
  const doors = withDoors || noSits ? r.doors : []
  // The rest of the team = those who do the same work.
  const mates = view.others.filter((o) => o.id !== person.id && o.setter === (kind === 'setter'))
  const self = new Set([person.id])
  const at = (day: string) => zonedInstant(day, '00:00', zone)
  const signedSales = salesAndSits(person, sales, history)
  const funnel = history ? learnFunnel(creditedHistory(history, self, kind, doors), now, []).steps : []
  const closeRate = funnel.find((x) => x.key === 'sitToSale')

  // ── The counts, by the page's own rule: this month, and the last 90 days against the time before. ──
  const recentFrom = addDaysYmd(today, 1 - PACE_DAYS)
  const recentStart = at(recentFrom)
  const series = coachingSeries([person], data, [
    { label: 'month', start: at(month.start), end: now },
    { label: 'recent', start: recentStart, end: now },
    { label: 'before', start: new Date(yearAgo), end: new Date(recentStart.getTime() - 1) },
  ]).buckets
  const counts = (i: number): CoachingCounts => { const { sets, booked, sits, sales: sold } = series[i]; return { sets, booked, sits, sales: sold } }

  const quotesOf = (people: ReadonlySet<string>) => quoteRecords(quoteCompany ? quotes.filter((q) => people.has(quoteOwner(q) ?? '')) : sentQuotes(quotes.filter((q) => people.has(quoteOwner(q) ?? '')), new Set(signedSales.flatMap((s) => s.deal ?? []))), nowIso)
  const quoteStep = noSits || quoteCompany ? learnQuotes(quotesOf(self), now, []) : null
  /** Coached and planned on quotes: the company sells by quote, or this person does and has enough of them to know the rate. */
  const byQuote = quoteCompany || (quoteStep !== null && quoteStep.rate !== null)
  const myQuotes = quoteCompany || noSits ? quotesOf(self).filter((q) => q.at >= yearAgo) : []
  const quotesIn = (from: number, to: number) => myQuotes.filter((q) => { const t = Date.parse(q.at); return t >= from && t < to }).length

  // ── The rates: theirs, and the rest of the team's (people who do the same work). ──
  const team = new Set(mates.map((m) => m.id))
  // The rest of a team that inspects quotes after a sit: no fair comparison with someone who does not.
  const teamQuotes = quoteCompany ? quotes.filter((q) => team.has(quoteOwner(q) ?? '')) : []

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
  const own = quoteCompany ? { recent: quotesIn(recentStart.getTime(), now.getTime()), before: quotesIn(0, recentStart.getTime()) }
    : kind === 'setter' ? { recent: series[1].sets, before: series[2].sets } : { recent: series[1].booked, before: series[2].booked }
  const [from, cut] = [firstAt ?? now.getTime(), recentStart.getTime()]
  const mateEvents = quoteCompany ? teamQuotes.flatMap((q) => quoteRecords([q], nowIso).map((x) => ({ id: quoteOwner(q)!, t: Date.parse(x.at) })))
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
  const doorsIn = (from: number, to: number) => doors.filter((d) => { const t = Date.parse(d.at); return d.user_id === person.id && t >= from && t < to }).length
  const best: CoachForecast['best'] = {}
  for (const [i, b] of Array.from(pastCounts.entries())) {
    const quoted = quoteCompany || noSits ? quotesIn(at(`${past[i]}-01`).getTime(), at(`${addGoalMonths(past[i], 1)}-01`).getTime()) : 0
    if (b.sales > (best.sales?.count ?? 0)) best.sales = { count: b.sales, label: b.label, doors: doorsIn(at(`${past[i]}-01`).getTime(), at(`${addGoalMonths(past[i], 1)}-01`).getTime()) }
    for (const [k, v] of [['sets', b.sets], ['sits', b.sits], ['quotes', quoted]] as const) if (v > (best[k]?.count ?? 0)) best[k] = { count: v, label: b.label }
  }
  const monthStart = at(month.start).getTime()
  const closeFrom = now.getTime() - (closeRate?.days ?? 365) * 86_400_000
  let salesNoSit = 0
  let salesCounted = 0
  const oddSales = { noResult: 0, earlier: 0 }
  for (const { signed, sat } of signedSales) {
    if (signed >= closeFrom) {
      salesCounted++
      if (sat === undefined) salesNoSit++
    }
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
  const setsPerWeek = kind === 'setter' ? weeklyInspectionsGoal(goalRows, person.id, today) : null
  // By their own time: someone here for 30 days is not divided by 90.
  const averageSaleNow = dollars && average.days !== null ? average.value : null
  const judged = history ? judge({ person, others: view.others, history, doors, withDoors, now, recentDays, averageSale: averageSaleNow }) : null
  // Quotes are compared with the team's only where everyone sells by quote.
  const teamStep = quoteCompany && team.size >= MIN_TEAM && Array.from(team).filter((id) => teamQuotes.filter((q) => quoteOwner(q) === id).length >= MIN_EACH).length >= MIN_TEAM ? learnQuotes(quotesOf(team), now, []) : null
  const quoteAnswer = byQuote ? coachStep({ kind, steps: [quoteStep!], team: teamStep ? [teamStep] : [], perMonth: { quoteToSale: (quotesIn(cut, now.getTime()) / recentDays) * 30 }, averageSale: averageSaleNow }) : null
  const { step, ahead, watch, compared } = quoteAnswer ?? (judged && !noSits ? judged : { step: null, ahead: null, watch: null, compared: [] as [] })
  const steps = byQuote ? [quoteStep!] : noSits ? [] : judged?.steps ?? []
  const known = [...funnel, ...(quoteStep ? [quoteStep] : [])]
  const doneSoFar = kind === 'setter' ? data.appts.filter((a) => countsAsInspectionSet(a) && a.canvasser_user_id === person.id).length : quoteCompany ? myQuotes.length : data.sits.filter(theirs).length
  return {
    kind, shape,
    words: { ...(profile.id === 'roofing' ? { sets: 'Sets', sits: 'Sits' } : { sets: inspectionsSetLabel(profile), sits: sitsLabel(profile) }), visits: `${t(profile, 'inspection')}s` },
    month: { label: month.label, daysLeft: outlook.daysLeft, workdays: workdays(addDaysYmd(today, 1), month.end), counts: counts(0), quotes: quotesIn(at(month.start).getTime(), now.getTime()), doors: doorsIn(at(month.start).getTime(), now.getTime() + 1) },
    next: { label: monthName(nextMonth), workdays: workdays(`${nextMonth}-01`, lastDayOf(nextMonth)) },
    lately: { days: recentDays, counts: counts(1), quotes: quotesIn(recentStart.getTime(), now.getTime()), doors: doors.filter((d) => d.user_id === person.id && Date.parse(d.at) >= cut).length },
    rates: Object.fromEntries(known.map((x) => [x.key, { rate: x.rate, sample: x.sample }])),
    outlook: { likely: countEarned ? countOutlook.likely : null, high: countEarned ? countOutlook.high : null, bestStretch: countOutlook.bestStretch },
    best, oddSales, salesNoSit, salesCounted, noSits,
    sold: !dollars ? null : { soFar: outlook.soFar, likely: refusal ? null : outlook.likely, low: refusal ? null : outlook.low, high: refusal ? null : outlook.high, bestStretch: outlook.bestStretch, why: refusal, tested: refusal || !tested ? null : { months: tested.months, averageMiss: tested.averageMiss } },
    step, ahead, watch, compared, doneSoFar,
    teamRates: { ...judged?.team, ...(teamStep?.rate != null ? { quoteToSale: teamStep.rate } : {}) },
    unsaved: history && kind === 'closer' ? unsavedOf(history, person.id, at(today).getTime()) : 0,
    fewer,
    // Someone who knocks no doors is not short of doors.
    thin: steps.filter((s) => s.rate === null && !(s.key === 'doorToSet' && s.sample === 0) && !(kind === 'closer' && s.key === 'setToSit')).map((s) => ({ key: s.key, sample: s.sample })),
    freshForMs: Math.min(KEEP_MS, at(addDaysYmd(today, 1)).getTime() - now.getTime()),
    empty: firstAt === null,
    sisuGoal: !!(goal.sales || goal.dollars || setsPerWeek),
    setsPerWeek,
    goal: kind === 'setter' ? null : goal.sales || (dollars && goal.dollars) ? { sales: goal.sales, dollars: dollars ? goal.dollars : null } : null,
  }
}
