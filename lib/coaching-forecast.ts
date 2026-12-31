/**
 * Team Coaching, one person's month (server only; app/api/coaching/forecast/route.ts is the gate and says who may ask and who sees
 * dollars). Sold and likely finish = `soldOutlook` over that person's own `rpt_sales` rows; rates = `learnFunnel` / `learnQuotes` over
 * their own records; counts = `coachingSeries`, the page's own. Nothing here is a second projection or a second way to count.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { readIncentiveGoals } from '@/lib/dashboard-role-loaders'
import { monthGoalsFromWeekly, weeklyInspectionsGoal } from '@/lib/dashboard-roles'
import { loadCoachingData, loadSitsAndSales } from '@/lib/coaching-data'
import { coachIndex, judge, unsavedOf, type CoachIndex } from '@/lib/coaching-judge'
import { newestChange } from '@/lib/coaching-changes'
import { quoteReader, sentQuotes, type CoachQuote } from '@/lib/coaching-quotes'
import { MIN_EACH, MIN_TEAM, coachStep, fewerThanTeam, type CoachForecast } from '@/lib/coaching-step'
import { coachingSeries, type CoachingCounts, type CoachingData } from '@/lib/coaching-trend'
import { doorRepeatMinutes, loadBoardDoors, type BoardDoor } from '@/lib/door-counts'
import { averageSale, loadForecastShape, readCompany, yearOfDoors } from '@/lib/forecast-page'
import type { CloseRate } from '@/lib/coaching-rate'
import { learnParts, learnQuotes, quoteRecords, type ForecastHistory } from '@/lib/goals-forecast'
import { SOLD_HISTORY_MS, buildForecastHistory, fetchSignedContracts, sitOutcomesOf, soldRowsOf } from '@/lib/goals-scorecard'
import { countsAsInspectionSet } from '@/lib/inspection-set-metrics'
import { readOrgFeatureSettings } from '@/lib/org-features'
import { inspectionsSetLabel, resolveOrgProfile, sitsLabel, t } from '@/lib/org-profile'
import { addDaysYmd, daysBetweenYmd } from '@/lib/payroll-week-schedule'
import { keepFor } from '@/lib/keep-for'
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

type Person = {
  id: string
  setter: boolean
  /** Their job is selling or setting (the Sisu boards' lanes). false = office, crews: never told to get to 20 sits. */
  sells?: boolean
  /** When their login was made: how new someone is who has no records yet. */
  created_at?: string | null
}
/** "New" = their first record is this many days old at most. */
const NEW_DAYS = 183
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
  const satAt = new Map((history?.sits ?? []).map((x) => [x.opportunityId, Date.parse(x.at)]))
  const sold = { setter: new Map<string, Contracts>(), closer: new Map<string, Contracts>() }
  for (const c of sales) for (const [lane, id] of [['setter', c.setter_user_id], ['closer', c.closer_user_id]] as const) if (id) sold[lane].set(id, [...(sold[lane].get(id) ?? []), c])
  const salesOf = (p: Person): Contracts => sold[p.setter ? 'setter' : 'closer'].get(p.id) ?? []
  const withoutVisits = history ? coachIndex(history, []) : null
  const startOfToday = zonedInstant(ymdInZone(now, zone), '00:00', zone).getTime()
  const without = history && withoutVisits ? ask.filter((p) => sellsWithoutSits(p, salesAndSits(p, salesOf(p), satAt), history, withoutVisits, now, startOfToday)) : []
  const [{ quotes, ownerOf }, doors] = await Promise.all([
    byQuotes || without.length ? quoteReader(admin, orgId) : { quotes: [], ownerOf: () => null } as Awaited<ReturnType<typeof quoteReader>>,
    everyDoor ?? (knocks && without.length ? doorsRead(without.length === 1 ? without[0].id : undefined) : [] as BoardDoor[]),
  ])
  return { profile, zone, now, shape, knocks, month, data, sales, history, matched, goalRows, quotes, ownerOf, doors, without: new Set(ids(without)), index: history ? coachIndex(history, doors) : null, answers: new Map<string, CoachForecast>(), of: recordsByPerson(data, now.toISOString(), quotes, ownerOf), dayOf: dayReader(now, zone), satAt, salesOf }
}
export type CoachRecords = Awaited<ReturnType<typeof loadCoachRecords>>

/** The company's day of a time in the last year: found among the year's midnights, not worked out for every row. */
function dayReader(now: Date, zone: string): (t: number) => string {
  const today = ymdInZone(now, zone)
  const days = Array.from({ length: 370 }, (_, i) => addDaysYmd(today, i - 368))
  const starts = days.map((d) => zonedInstant(d, '00:00', zone).getTime())
  return (t) => {
    if (t < starts[0] || t >= starts[starts.length - 1]) return ymdInZone(new Date(t), zone)
    let [lo, hi] = [0, starts.length]
    while (lo < hi) { const mid = (lo + hi) >> 1; if (starts[mid] <= t) lo = mid + 1; else hi = mid }
    return days[lo - 1]
  }
}

/** Each person's own rows, and when everyone's work was booked, sorted out once: 40 people then do not each read the whole company again. */
function recordsByPerson(data: CoachingData, nowIso: string, quotes: readonly CoachQuote[], ownerOf: (q: CoachQuote) => string | null) {
  const mine = new Map<string, CoachingData>()
  const events: Record<'setter' | 'closer' | 'quotes', { id: string; t: number }[]> = { setter: [], closer: [], quotes: [] }
  const add = <K extends keyof CoachingData>(key: K, row: CoachingData[K][number], people: (string | null)[]) => {
    for (const id of Array.from(new Set(people))) {
      if (!id) continue
      let d = mine.get(id)
      if (!d) mine.set(id, (d = { appts: [], sits: [], sales: [] }))
      ;(d[key] as CoachingData[K][number][]).push(row)
    }
  }
  for (const a of data.appts) {
    add('appts', a, [a.canvasser_user_id, a.closer_user_id])
    if (!countsAsInspectionSet(a)) continue
    const t = Date.parse(a.created_at)
    if (a.canvasser_user_id) events.setter.push({ id: a.canvasser_user_id, t })
    if (a.closer_user_id) events.closer.push({ id: a.closer_user_id, t })
  }
  for (const x of data.sits) add('sits', x, [x.setter_user_id, x.owner_user_id])
  for (const x of data.sales) add('sales', x, [x.setter_user_id, x.owner_user_id])
  for (const q of quotes) { const id = ownerOf(q); if (id) for (const x of quoteRecords([q], nowIso)) events.quotes.push({ id, t: Date.parse(x.at) }) }
  return { data: (id: string): CoachingData => mine.get(id) ?? { appts: [], sits: [], sales: [] }, events }
}

type Contracts = Awaited<ReturnType<typeof fetchSignedContracts>>
/** Their sales, each once, and the sit it came from. */
function salesAndSits(person: Person, sales: Contracts, satAt: ReadonlyMap<string, number>) {
  const out: { signed: number; sat: number | undefined; deal: string | null }[] = []
  const seen = new Set<string>()
  for (const r of sales) {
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
 * Read from their records, never a setting. Judged on the last half year, or on the year when that holds too few sales. Someone whose visits
 * were booked and never answered is not one: a sale whose deal had a visit booked is a missing result, and so are visits left open.
 */
function sellsWithoutSits(person: Person, all: ReturnType<typeof salesAndSits>, history: ForecastHistory, index: CoachIndex, now: Date, startOfToday: number): boolean {
  if (person.setter || index.booked(person.id).filter((s) => s.noResult && Date.parse(s.at) < startOfToday).length >= MIN_NO_SIT_SALES) return false
  const booked = new Set(history.sets.map((s) => s.opportunityId))
  const lately = all.filter((s) => s.signed >= now.getTime() - 180 * 86_400_000)
  const judged = lately.length >= MIN_NO_SIT_SALES ? lately : all.filter((s) => s.signed >= now.getTime() - YEAR)
  return judged.length >= MIN_NO_SIT_SALES && judged.filter((s) => s.sat === undefined && !(s.deal && booked.has(s.deal))).length * 2 > judged.length
    && learnParts([index.parts(person.id, 'closer', false)], now).find((x) => x.key === 'sitToSale')?.rate === null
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
export async function loadCoachForecast(admin: SupabaseClient, orgId: string, person: Person, view: { others: Person[]; dollars: boolean; whole?: boolean }, now = new Date()): Promise<CoachForecast> {
  return coachForecast(await keptCoachRecords(admin, orgId, [person, ...view.others], view.whole, now), person, view)
}

/**
 * The year's read, kept ten minutes (never past the company's midnight): the table, every period of it and each person's card on that page are
 * worked out from the same records. Something saved since (`newestChange`) is read at once. The key is the company and exactly these people, so nobody is given a page they may not see.
 */
export async function keptCoachRecords(admin: SupabaseClient, orgId: string, people: readonly Person[], whole = false, now = new Date()): Promise<CoachRecords> {
  const key = Array.from(new Set(people.map((p) => `${p.id}${p.setter ? '+' : ''}`))).sort().join(',')
  return keepFor(`coach:${orgId}:${whole}:${key}`, (r) => leftMs(r), () => loadCoachRecords(admin, orgId, people, [], now, whole), await newestChange(admin, orgId))
}
/** How long an answer from these records may still be shown. */
const leftMs = (r: CoachRecords): number => Math.max(0, Math.min(r.now.getTime() + KEEP_MS, zonedInstant(addDaysYmd(ymdInZone(r.now, r.zone), 1), '00:00', r.zone).getTime()) - Date.now())

/** One person's whole answer, for their card and the table's "Work on" alike; worked out once for these records and this page. */
export function coachForecast(r: CoachRecords, person: Person, view: { others: readonly Person[]; dollars: boolean }): CoachForecast {
  const key = JSON.stringify([person, view.dollars, view.others.filter((o) => o.id !== person.id).map((o) => `${o.id}${o.setter ? '+' : ''}`).sort()])
  let f = r.answers.get(key)
  if (!f) r.answers.set(key, (f = workOutForecast(r, person, view)))
  // The browser asks again after a minute: this memory answers cheaply, and only it knows whether something was saved.
  return { ...f, freshForMs: Math.min(60_000, leftMs(r)) }
}
function workOutForecast(r: CoachRecords, person: Person, view: { others: readonly Person[]; dollars: boolean }): CoachForecast {
  const { profile, zone, now, shape, month, history, goalRows, quotes, ownerOf: quoteOwner } = r
  const today = ymdInZone(now, zone)
  const nowIso = now.toISOString()
  const yearAgo = new Date(now.getTime() - YEAR).toISOString()
  const kind = person.setter ? 'setter' as const : 'closer' as const
  const withDoors = r.knocks && kind === 'setter'
  const quoteCompany = shape === 'quotes' && kind === 'closer'
  const noSits = r.without.has(person.id)
  const doors = withDoors || noSits ? (r.index?.doors(person.id) ?? []) : []
  // The rest of the team = those who do the same work.
  const data = r.of.data(person.id)
  const mates = view.others.filter((o) => o.id !== person.id && o.setter === (kind === 'setter'))
  const self = new Set([person.id])
  const at = (day: string) => zonedInstant(day, '00:00', zone)
  const signedSales = history ? salesAndSits(person, r.salesOf(person), r.satAt) : []
  const funnel = r.index ? learnParts([r.index.parts(person.id, kind, false)], now) : []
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
    ...data.sits.filter(theirs).map((x) => x.at), ...data.sales.filter(theirs).map((x) => x.at), ...myQuotes.map((q) => q.at), ...doors.map((d) => d.at),
  ].flatMap((x) => (x ? [Date.parse(x)] : [])).reduce<number | null>((m, t) => (m === null || t < m ? t : m), null)
  const firstDay = firstAt === null ? null : ymdInZone(new Date(firstAt), zone)
  const recentDays = firstDay && firstDay > recentFrom ? daysBetweenYmd(firstDay, today) + 1 : PACE_DAYS
  const beforeDays = firstDay && firstDay < recentFrom ? daysBetweenYmd(firstDay, recentFrom) : 0

  // ── Did their work fall more than the team's over the same days (since their own first day)? ──
  const own = quoteCompany ? { recent: quotesIn(recentStart.getTime(), now.getTime()), before: quotesIn(0, recentStart.getTime()) }
    : kind === 'setter' ? { recent: series[1].sets, before: series[2].sets } : { recent: series[1].booked, before: series[2].booked }
  const [from, cut] = [firstAt ?? now.getTime(), recentStart.getTime()]
  const mateEvents = r.of.events[quoteCompany ? 'quotes' : kind]
  const fewer = fewerThanTeam({ ...own, recentDays, beforeDays }, mateEvents.filter((e) => team.has(e.id) && e.t >= from), cut)

  // ── What a goal is worked back with: how far a month can get on counts, their best month, and sales no sit of this month explains. ──
  const goalDays = (kind === 'setter' ? data.appts.filter((a) => countsAsInspectionSet(a) && a.canvasser_user_id === person.id).map((a) => a.created_at) : data.sales.filter(theirs).map((x) => x.at))
    .flatMap((x) => (x ? [{ day: r.dayOf(Date.parse(x)), amount: 1, sale: true }] : []))
  const countOutlook = soldOutlook(goalDays, { start: month.start, end: month.end, today })
  const countEarned = countOutlook.likely !== null && personFinishRefusal(lookBack(goalDays, today, countOutlook.daysLeft + 1)) === null
  const nextMonth = addGoalMonths(month.months[0], 1)
  const past = Array.from({ length: 11 }, (_, i) => addGoalMonths(month.months[0], -1 - i))
  const pastCounts = coachingSeries([person], data, past.map((m) => ({ label: monthName(m).split(' ')[0], start: at(`${m}-01`), end: new Date(at(`${addGoalMonths(m, 1)}-01`).getTime() - 1) }))).buckets
  const doorsIn = (from: number, to: number) => doors.filter((d) => { const t = Date.parse(d.at); return t >= from && t < to }).length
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
  const rows = soldRowsOf(kind === 'closer' ? r.salesOf(person) : [], zone)
  const outlook = soldOutlook(rows, { start: month.start, end: month.end, today })
  const tested = outlook.likely === null ? null : lookBack(rows, today, outlook.daysLeft + 1)
  const refusal = outlook.likely === null ? outlook.why : personFinishRefusal(tested)
  const average = averageSale(rows, today, [])
  const dollars = view.dollars && kind === 'closer'
  const goal = monthGoalsFromWeekly(goalRows, month.start, self)
  const setsPerWeek = kind === 'setter' ? weeklyInspectionsGoal(goalRows, person.id, today) : null
  // By their own time: someone here for 30 days is not divided by 90.
  const averageSaleNow = dollars && average.days !== null ? average.value : null
  const judged = history && r.index ? judge({ person, others: view.others, history, index: r.index, withDoors, now, recentDays, averageSale: averageSaleNow }) : null
  // Quotes are compared with the team's only where everyone sells by quote.
  const teamStep = quoteCompany && team.size >= MIN_TEAM && Array.from(team).filter((id) => teamQuotes.filter((q) => quoteOwner(q) === id).length >= MIN_EACH).length >= MIN_TEAM ? learnQuotes(quotesOf(team), now, []) : null
  const quoteAnswer = byQuote ? coachStep({ kind, steps: [quoteStep!], team: teamStep ? [teamStep] : [], perMonth: { quoteToSale: (quotesIn(cut, now.getTime()) / recentDays) * 30 }, averageSale: averageSaleNow }) : null
  const { step, ahead, watch, compared, same } = quoteAnswer ?? (judged && !noSits ? judged : { step: null, ahead: null, watch: null, compared: [] as [], same: {} })
  const steps = byQuote ? [quoteStep!] : noSits ? [] : judged?.steps ?? []
  const known = [...funnel, ...(quoteStep ? [quoteStep] : [])]
  const doneSoFar = kind === 'setter' ? data.appts.filter((a) => countsAsInspectionSet(a) && a.canvasser_user_id === person.id).length : quoteCompany ? myQuotes.length : data.sits.filter(theirs).length
  /** Booked for a closer lately, and by whom. */
  const lately = kind === 'closer' && !quoteCompany ? data.appts.filter((a) => countsAsInspectionSet(a) && a.closer_user_id === person.id && Date.parse(a.created_at) >= cut) : []
  const fromSetter = (a: { canvasser_user_id: string | null }) => !!a.canvasser_user_id && a.canvasser_user_id !== person.id
  return {
    kind, shape,
    words: { ...(profile.id === 'roofing' ? { sets: 'Sets', sits: 'Sits' } : { sets: inspectionsSetLabel(profile), sits: sitsLabel(profile) }), visits: `${t(profile, 'inspection')}s` },
    month: { label: month.label, daysLeft: outlook.daysLeft, workdays: workdays(addDaysYmd(today, 1), month.end), counts: counts(0), quotes: quotesIn(at(month.start).getTime(), now.getTime()), doors: doorsIn(at(month.start).getTime(), now.getTime() + 1) },
    next: { label: monthName(nextMonth), workdays: workdays(`${nextMonth}-01`, lastDayOf(nextMonth)) },
    lately: { days: recentDays, counts: counts(1), quotes: quotesIn(recentStart.getTime(), now.getTime()), doors: doors.filter((d) => Date.parse(d.at) >= cut).length },
    rates: Object.fromEntries(known.map((x) => [x.key, { rate: x.rate, sample: x.sample }])),
    outlook: { likely: countEarned ? countOutlook.likely : null, high: countEarned ? countOutlook.high : null, bestStretch: countOutlook.bestStretch },
    best, oddSales, salesNoSit, salesCounted, noSits,
    sold: !dollars ? null : { soFar: outlook.soFar, likely: refusal ? null : outlook.likely, low: refusal ? null : outlook.low, high: refusal ? null : outlook.high, bestStretch: outlook.bestStretch, why: refusal, tested: refusal || !tested ? null : { months: tested.months, averageMiss: tested.averageMiss } },
    step, ahead, watch, compared, same, doneSoFar,
    teamRates: { ...judged?.team, ...(teamStep?.rate != null ? { quoteToSale: teamStep.rate } : {}) },
    unsaved: r.index && kind === 'closer' ? unsavedOf(r.index, person.id, at(today).getTime()) : 0,
    fewer,
    // Someone who knocks no doors is not short of doors.
    thin: steps.filter((s) => s.rate === null && !(s.key === 'doorToSet' && s.sample === 0) && !(kind === 'closer' && s.key === 'setToSit')).map((s) => ({ key: s.key, sample: s.sample })),
    freshForMs: 0, // said when it is sent
    empty: firstAt === null,
    sells: person.sells !== false, seesTeam: true,
    // How new they are: by their first record, else by their login.
    newHere: person.sells !== false && now.getTime() - (firstAt ?? (person.created_at ? Date.parse(person.created_at) : now.getTime())) <= NEW_DAYS * 86_400_000,
    ownBooked: lately.filter((a) => !fromSetter(a)).length,
    fedBySetters: lately.filter(fromSetter).length * 2 > lately.length,
    sisuGoal: !!(goal.sales || goal.dollars || setsPerWeek),
    setsPerWeek,
    goal: kind === 'setter' ? null : goal.sales || (dollars && goal.dollars) ? { sales: goal.sales, dollars: dollars ? goal.dollars : null } : null,
  }
}
