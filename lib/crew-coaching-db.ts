/**
 * Team Coaching → Crews, server side (rules in lib/crew-coaching.ts). Read-only. Company-scoped through orgDb. Every list is paged past
 * 1,000 rows; a failed read throws (never a 0). Only a table or column a company does not have yet reads as "none".
 *
 * No second time engine: a job's crew hours ARE the labor report's (`loadJobLabor`, the crew's cells); a visit's and a day's come from
 * the same rule (`summarizeJobLabor` / `stopWorkIntervals`, several-lots split by `entryStops`).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import {
  crewCard,
  fitSize,
  otherWork,
  rankCrews,
  serviceNoun,
  sizeUnitOf,
  sizeWords,
  type CrewCard,
  type CrewDay,
  type CrewUnit,
  type SizeUnit,
} from '@/lib/crew-coaching'
import type { OwnCrew } from '@/lib/crew-coaching-access'
import { isCrewWorkVisit } from '@/lib/crew-incentives'
import { chunks } from '@/lib/id-chunks'
import { laborEstimate, summarizeJobLabor } from '@/lib/job-labor'
import { loadJobLabor, loadSoldLaborLines } from '@/lib/job-labor-db'
import { proposalByJob } from '@/lib/job-materials-need'
import { loadLotPallets } from '@/lib/lot-pallets-db'
import { loadOrgTrades, MIXED_JOB_TYPE, tradeLabel } from '@/lib/org-trades'
import { isCountedLine } from '@/lib/quotes/pricing'
import { fetchSupabaseAllPages, selectIn } from '@/lib/supabase-fetch-all-pages'
import { isMissingColumn, isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import {
  clipIntervals,
  entryFromRow,
  entryStops,
  localTimeToInstant,
  localYmd,
  mergeIntervals,
  stopWorkIntervals,
  subtractIntervals,
  TIME_ENTRY_COLUMNS,
  totalSeconds,
  type Interval,
  type TimeEntry,
} from '@/lib/time-tracking'
import { loadClockConfig } from '@/lib/time-tracking-db'

/** Work orders that send someone back to fix finished work: counted as return visits, never as finished jobs. */
const RETURN_TYPES = ['go_back', 'warranty', 'punch_list']
export const CREW_COACHING_MONTHS = 6
const DAY_MS = 86_400_000

type Row = Record<string, unknown>
type Wo = {
  id: string; job_id: string | null; trade: string | null; status: string | null; work_order_type: string | null; visit_step: string | null
  assigned_sub_id: string | null; scheduled_date: string | null; completed_at: string | null; created_at: string | null
  estimated_hours: number | string | null; service_plan_id: string | null; property_id: string | null; address: string | null
}
const WO_COLS = 'id, job_id, trade, status, work_order_type, visit_step, assigned_sub_id, scheduled_date, completed_at, created_at, estimated_hours, service_plan_id, property_id, address'
type Job = {
  id: string; status: string | null; completed_at: string | null; job_type: string | null; estimated_hours: number | string | null
  property_id: string | null; address_text: string | null; project_id: string | null; linked_proposal_id?: string | null; accepted_proposal_id?: string | null
  custom_fields?: unknown
}
const JOB_COLS = 'id, status, completed_at, job_type, estimated_hours, property_id, address_text, project_id, linked_proposal_id, accepted_proposal_id'
type Size = { unit: SizeUnit; value: number }

const num = (v: unknown): number | null => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const badClock = (e: TimeEntry) => e.needsReview || e.source === 'auto_closed' || e.endSource === 'auto_closed'
const iv = (e: TimeEntry): Interval => ({ start: Date.parse(e.startedAt), end: Date.parse(e.endedAt!) })
const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]) }
/**
 * The size of a job's sold lines: the first unit they are sold in (pallets and area first). Two different items in that unit
 * may be unlike areas (a house and a driveway), which are never added: `several`, with `same` when every item has one quantity
 * (shingles and felt, both 25 squares: that is the size).
 */
const SIZE_ORDER: SizeUnit[] = ['pallet', 'sqft', 'square', 'yard', 'lf']
function sizeOfLines(lines: ReadonlyArray<{ item: string | null; unit: string | null; qty: number }>): Size | { several: true; same: Size | null } | null {
  const totals = new Map<SizeUnit, Map<string, number>>()
  lines.forEach((l, i) => {
    const u = (l.unit ?? '').trim().toLowerCase()
    const unit: SizeUnit | null = u === 'sqft' || u === 'per_sqft' || u === 'acre' ? 'sqft' : u === 'pallet' || u === 'lf' || u === 'square' || u === 'yard' ? u : null
    if (!unit || !(l.qty > 0)) return
    const items = totals.get(unit) ?? new Map<string, number>()
    const key = l.item ?? `line ${i}`
    items.set(key, (items.get(key) ?? 0) + l.qty * (u === 'acre' ? 43_560 : 1))
    totals.set(unit, items)
  })
  const unit = SIZE_ORDER.find((x) => totals.has(x))
  if (!unit) return null
  const [first, ...rest] = Array.from(totals.get(unit)!.values())
  if (!rest.length) return { unit, value: first }
  return { several: true, same: rest.every((q) => Math.abs(q - first) < 1e-6) ? { unit, value: first } : null }
}

type FieldDef = { id: string; entity: string; label: string; unit: SizeUnit; times: number }
/** One size a job or visit might be measured by. */
type Candidate = Size & { noun: string | null; own: boolean }
function customSizes(defs: readonly FieldDef[], entity: string, values: unknown, own: boolean): Candidate[] {
  const v = values && typeof values === 'object' ? (values as Record<string, unknown>) : {}
  return defs.flatMap((d) => {
    const n = d.entity === entity ? num(v[d.id]) : null
    return n !== null && n > 0 ? [{ unit: d.unit, value: n * d.times, noun: sizeWords(d.label).noun, own }] : []
  })
}
/** The words for a stop's noun and for what to add: from the size used, else from the service (a job is not renamed by its work type). */
function wordsFor(size: Candidate | null, service: string, visit: boolean): { noun: string | null; sizeName: string } {
  const noun = size?.noun ?? (visit ? serviceNoun(service) : null)
  const add = size?.noun ?? serviceNoun(service)
  return { noun, sizeName: add ? `${add} size` : 'size' }
}

export async function loadCrewCoaching(
  admin: SupabaseClient,
  orgId: string,
  access: {
    crews: OwnCrew[]
    only: string[] | null
    leads: string[]
    /** reports:financials: without it no price-book estimate is used or read. */
    withMoney: boolean
    /** The viewer may open the labor report: the address lists are sent. */
    addresses: boolean
  },
  now: Date = new Date()
): Promise<{ crews: CrewCard[] }> {
  const db = orgDb(admin, orgId)
  const config = await loadClockConfig(admin, orgId)
  const tz = config.timeZone
  const dayFirst = config.settings.dayFirst
  const today = localYmd(now.getTime(), tz)
  const [year, month] = today.split('-').map(Number)
  const months = Array.from({ length: CREW_COACHING_MONTHS }, (_, i) => new Date(Date.UTC(year, month - CREW_COACHING_MONTHS + i, 15)).toISOString().slice(0, 7))
  const startYmd = `${months[0]}-01`
  const startIso = localTimeToInstant(startYmd, '00:00', tz)!.toISOString()
  const crewIds = access.crews.map((c) => c.id)
  const crewSet = new Set(crewIds)
  const inMonths = (day: string) => day >= startYmd && day <= today

  // ── The clock ────────────────────────────────────────────────────────────────────────────────────────────────────
  const workRows = await selectIn<Row>(crewIds, (c, from, to) =>
    db.from('time_entries').select(TIME_ENTRY_COLUMNS).eq('kind', 'work').is('removed_at', null).in('sub_id', c).gte('started_at', startIso).order('started_at').order('id').range(from, to))
  const work = workRows.map(entryFromRow).filter((e) => e.userId && e.subId)
  const users = Array.from(new Set(work.map((e) => e.userId!)))
  const personRows = await selectIn<Row>(users, (c, from, to) =>
    db.from('time_entries').select(TIME_ENTRY_COLUMNS).in('kind', ['break', 'shift']).is('removed_at', null).in('user_id', c).gte('started_at', new Date(Date.parse(startIso) - DAY_MS).toISOString()).order('started_at').order('id').range(from, to))
  const personEntries = new Map<string, TimeEntry[]>()
  for (const e of personRows.map(entryFromRow)) if (e.userId) push(personEntries, e.userId, e)

  // ── Work orders, moves and jobs ──────────────────────────────────────────────────────────────────────────────────
  const [scheduled, finished, returnOrders] = await Promise.all([
    selectIn<Wo>(crewIds, (c, from, to) => db.from('work_orders').select(WO_COLS).in('assigned_sub_id', c).gte('scheduled_date', startYmd).order('id').range(from, to)),
    selectIn<Wo>(crewIds, (c, from, to) => db.from('work_orders').select(WO_COLS).in('assigned_sub_id', c).gte('completed_at', startIso).order('id').range(from, to)),
    fetchSupabaseAllPages<Wo>((from, to) => db.from('work_orders').select(WO_COLS).in('work_order_type', RETURN_TYPES).gte('created_at', startIso).order('id').range(from, to)),
  ])
  let moves: Array<{ work_order_id: string; from_date: string; reason: string | null }> = []
  try {
    moves = await fetchSupabaseAllPages((from, to) => db.from('work_order_moves').select('work_order_id, from_date, reason').gte('from_date', startYmd).order('id').range(from, to))
  } catch (e) {
    if (!isMissingTable(e as { code?: string })) throw e
  }
  const wos = new Map<string, Wo>()
  for (const w of [...scheduled, ...finished, ...returnOrders]) wos.set(w.id, w)
  const stopIds = [...work.flatMap((e) => entryStops(e).map((s) => s.workOrderId)), ...moves.map((m) => m.work_order_id)]
  const missing = Array.from(new Set(stopIds.filter((id): id is string => !!id && !wos.has(id))))
  for (const w of await selectIn<Wo>(missing, (c) => db.from('work_orders').select(WO_COLS).in('id', c))) wos.set(w.id, w)

  const jobIds = Array.from(new Set([...work.flatMap((e) => entryStops(e).map((s) => s.jobId)), ...Array.from(wos.values()).map((w) => w.job_id)].filter((x): x is string => !!x)))
  // Every order of those jobs (undated, unassigned, another sub's): whether a job is shared is decided on all of them.
  for (const w of await selectIn<Wo>(jobIds, (c, from, to) => db.from('work_orders').select(WO_COLS).in('job_id', c).order('id').range(from, to))) wos.set(w.id, w)
  let jobCols = `${JOB_COLS}, custom_fields`
  const jobRows: Job[] = []
  for (const c of chunks(jobIds)) {
    let res = await db.from('production_jobs').select(jobCols).in('id', c)
    if (res.error && isMissingColumn(res.error, 'custom_fields')) res = await db.from('production_jobs').select((jobCols = JOB_COLS)).in('id', c)
    if (res.error) throw new Error(res.error.message)
    jobRows.push(...((res.data ?? []) as unknown as Job[]))
  }
  const jobs = new Map(jobRows.map((j) => [j.id, j]))

  // ── Who did what: one unit per crew per job, and per crew per visit with no job ──────────────────────────────────
  const byJob = new Map<string, TimeEntry[]>()
  const byVisit = new Map<string, TimeEntry[]>()
  for (const e of work) {
    for (const s of entryStops(e)) {
      if (s.jobId) { if (!byJob.get(s.jobId)?.includes(e)) push(byJob, s.jobId, e) }
      else if (s.workOrderId) push(byVisit, s.workOrderId, e)
    }
  }
  const stopsOf = new Map<string, Wo[]>()
  for (const w of Array.from(wos.values())) {
    if (w.job_id && w.status !== 'cancelled' && !RETURN_TYPES.includes(w.work_order_type ?? '')) push(stopsOf, w.job_id, w)
  }
  const done = (j: Job) => j.status === 'complete' || j.status === 'collected'
  const jobPairs: Array<{ crewId: string; job: Job; entries: TimeEntry[]; day: string }> = []
  for (const job of jobRows) {
    if (job.status === 'cancelled') continue
    const stops = stopsOf.get(job.id) ?? []
    const entries = byJob.get(job.id) ?? []
    const crewsOnIt = new Set([...entries.map((e) => e.subId!), ...stops.map((w) => w.assigned_sub_id)].filter((c): c is string => !!c && crewSet.has(c)))
    for (const crewId of Array.from(crewsOnIt)) {
      const mine = entries.filter((e) => e.subId === crewId)
      const orders = stops.filter((w) => w.assigned_sub_id === crewId)
      // A job that more than one crew (or an unassigned trade) is on has no true share until it is complete.
      const shared = new Set([...entries.map((e) => e.subId!), ...stops.map((w) => w.assigned_sub_id ?? w.id)]).size > 1
      if (!done(job) && (shared || !orders.length || !orders.every((w) => w.status === 'completed'))) continue
      // Finished when the crew last worked it (a return visit's clock does not move the job to a later month).
      const own = mine.filter((e) => { const stop = entryStops(e).find((s) => s.jobId === job.id); return !RETURN_TYPES.includes((stop?.workOrderId && wos.get(stop.workOrderId)?.work_order_type) || '') })
      const last = own.length ? Math.max(...own.map((e) => Date.parse(e.startedAt))) : null
      const at = orders.map((w) => w.completed_at).find(Boolean) ?? job.completed_at
      const day = last !== null ? localYmd(last, tz) : at ? localYmd(Date.parse(at), tz) : orders[0]?.scheduled_date ?? null
      if (day && inMonths(day)) jobPairs.push({ crewId, job, entries: mine, day })
    }
  }
  const visits = Array.from(wos.values()).filter((w) => !w.job_id && w.status === 'completed' && !RETURN_TYPES.includes(w.work_order_type ?? '') && w.work_order_type !== 'inspection' && isCrewWorkVisit(w.visit_step))

  const trades = await loadOrgTrades(admin, orgId)
  const labor = await loadJobLabor(admin, orgId, Array.from(new Set(jobPairs.map((p) => p.job.id))), { trades, jobTypes: new Map(jobRows.map((j) => [j.id, j.job_type])) })
  if (!labor) throw new Error('The time clock is not set up')

  // ── Sizes and estimates ──────────────────────────────────────────────────────────────────────────────────────────
  type Plan = { id: string; name: string | null; trade: string | null; template_id: string | null; pricing: unknown; pricing_inputs: unknown }
  const planIds = Array.from(new Set(visits.map((w) => w.service_plan_id).filter((x): x is string => !!x)))
  const plans = new Map((await selectIn<Plan>(planIds, (c) => db.from('service_plans').select('id, name, trade, template_id, pricing, pricing_inputs').in('id', c))).map((p) => [p.id, p]))
  const propIds = Array.from(new Set([...visits.map((w) => w.property_id), ...jobPairs.map((p) => p.job.property_id)].filter((x): x is string => !!x)))
  type Prop = { id: string; address_text: string | null; custom_fields?: unknown }
  const props = new Map<string, Prop>()
  let propCols = 'id, address_text, custom_fields'
  for (const c of chunks(propIds)) {
    let res = await db.from('properties').select(propCols).in('id', c)
    if (res.error && isMissingColumn(res.error, 'custom_fields')) res = await db.from('properties').select((propCols = 'id, address_text')).in('id', c)
    if (res.error) throw new Error(res.error.message)
    for (const r of (res.data ?? []) as unknown as Prop[]) props.set(r.id, r)
  }
  let defRows: Array<{ id: string; entity: string; label: string }> = []
  try {
    defRows = await fetchSupabaseAllPages((from, to) => db.from('custom_field_definitions').select('id, entity, label').eq('field_type', 'number').eq('active', true).order('sort').order('id').range(from, to))
  } catch (e) {
    if (!isMissingTable(e as { code?: string })) throw e
  }
  const defs: FieldDef[] = defRows.flatMap((d) => { const u = sizeUnitOf(d.label); return u ? [{ ...d, ...u }] : [] })
  // The yard measured on the map (lawn work only): the newest per property.
  const yards = new Map<string, number>()
  try {
    for (const r of await selectIn<{ property_id: string; lawn_sqft: number | string }>(propIds, (c, from, to) =>
      db.from('area_measurements').select('property_id, lawn_sqft').in('property_id', c).gt('lawn_sqft', 0).order('created_at', { ascending: false }).order('id').range(from, to))) {
      if (!yards.has(r.property_id)) yards.set(r.property_id, Number(r.lawn_sqft))
    }
  } catch (e) {
    if (!isMissingTable(e as { code?: string })) throw e
  }
  const doneJobIds = Array.from(new Set(jobPairs.map((p) => p.job.id)))
  const [pallets, lotLines, quoteOf] = await Promise.all([
    loadLotPallets(admin, orgId, doneJobIds),
    access.withMoney ? loadSoldLaborLines(admin, orgId, doneJobIds) : Promise.resolve(new Map<string, Array<{ qty: number; hoursPerUnit: number | null }>>()),
    proposalByJob(admin, orgId, doneJobIds.map((id) => jobs.get(id)!) as Parameters<typeof proposalByJob>[2]),
  ])
  const lotUnits = new Map<string, Array<{ item: string | null; unit: string | null; qty: number }>>()
  try {
    for (const l of await selectIn<{ job_id: string; item_id: string | null; unit: string | null; qty: number | string }>(doneJobIds, (c, from, to) =>
      db.from('lot_work_lines').select('job_id, item_id, unit, qty').in('job_id', c).is('removed_at', null).order('id').range(from, to))) push(lotUnits, l.job_id, { item: l.item_id, unit: l.unit, qty: Number(l.qty) })
  } catch (e) {
    if (!isMissingTable(e as { code?: string })) throw e
  }
  type Line = { proposal_id: string; unit: string | null; quantity: number | string | null; pricebook_item_id: string | null; is_optional?: boolean | null; optional_default_on?: boolean | null; service_plan_template_id?: string | null }
  const quoteLines = new Map<string, Line[]>()
  let lineCols = 'proposal_id, unit, quantity, pricebook_item_id, is_optional, optional_default_on, service_plan_template_id'
  const quoteIds = Array.from(new Set(Array.from(quoteOf.values())))
  const readLines = () => selectIn<Line>(quoteIds, (c, from, to) => db.from('proposal_line_items').select(lineCols).in('proposal_id', c).order('id').range(from, to))
  let allLines: Line[]
  try {
    allLines = await readLines()
  } catch (e) {
    const err = e as { code?: string; message?: string }
    if (!['is_optional', 'optional_default_on', 'service_plan_template_id'].some((c) => isMissingColumn(err, c))) throw e
    lineCols = 'proposal_id, unit, quantity, pricebook_item_id'
    allLines = await readLines()
  }
  for (const l of allLines) if (isCountedLine(l) && !l.service_plan_template_id) push(quoteLines, l.proposal_id, l)
  const hoursPerUnit = new Map<string, number>()
  const itemIds = access.withMoney ? Array.from(new Set(allLines.map((l) => l.pricebook_item_id).filter((x): x is string => !!x))) : []
  try {
    for (const r of await selectIn<{ id: string; labor_hours_per_unit: number | string | null }>(itemIds, (c) => db.from('pricebook_items').select('id, labor_hours_per_unit').in('id', c))) {
      const h = num(r.labor_hours_per_unit)
      if (h !== null) hoursPerUnit.set(r.id, h)
    }
  } catch (e) {
    if (!isMissingColumn(e as { code?: string; message?: string }, 'labor_hours_per_unit')) throw e
  }

  const serviceWords = (...words: Array<string | null | undefined>) => words.filter(Boolean).join(' ').replace(/_/g, ' ')
  /** The measured yard is a lawn's size; `fitSize` decides whether this service is about a lawn. */
  const yardSizes = (propertyId: string | null): Candidate[] => {
    const yard = propertyId ? yards.get(propertyId) : undefined
    return yard ? [{ unit: 'sqft', value: yard, noun: 'lawn', own: false }] : []
  }

  // ── Units ────────────────────────────────────────────────────────────────────────────────────────────────────────
  const units: CrewUnit[] = []
  const problemOf = (entries: readonly TimeEntry[], seconds: number): CrewUnit['problem'] =>
    entries.some((e) => !e.endedAt) ? 'running' : entries.some(badClock) ? 'flagged' : seconds > 0 ? null : 'no_time'
  const summarize = (jobWork: TimeEntry[], jobId?: string) =>
    summarizeJobLabor({ jobWork, jobId, personEntries, names: new Map(), timeZone: tz, dayFirst, tradeOfStop: (w) => wos.get(w)?.trade ?? null, jobTrade: null, tradeLabel: (s) => s })

  for (const p of jobPairs) {
    const { job } = p
    const s = labor.byJob.get(job.id)!
    // The labor report's own hours for this crew on this job.
    const man = s.cells.filter((c) => c.subId === p.crewId).reduce((t, c) => t + c.seconds, 0)
    const trade = s.byWorkType[0]?.trade ?? (job.job_type && job.job_type !== MIXED_JOB_TYPE ? job.job_type : null)
    const prop = job.property_id ? props.get(job.property_id) : undefined
    const lot = lotUnits.get(job.id) ?? []
    const quote = (quoteOf.get(job.id) && quoteLines.get(quoteOf.get(job.id)!)) || []
    const used = pallets.get(job.id)?.used
    const service = serviceWords(trade, trade ? tradeLabel(trade, trades) : null, job.job_type)
    const fitted = fitSize([...customSizes(defs, 'job', job.custom_fields, true), ...customSizes(defs, 'property', prop?.custom_fields, false), ...yardSizes(job.property_id)], service)
    const fromLines = sizeOfLines(lot) ?? sizeOfLines(quote.map((l) => ({ item: l.pricebook_item_id, unit: l.unit, qty: Number(l.quantity) })))
    const size: Size | null = used && used > 0
      ? { unit: 'pallet', value: used }
      : fromLines && !('several' in fromLines) ? fromLines : fitted ? { unit: fitted.unit, value: fitted.value } : fromLines?.same ?? null
    const sold = lotLines.get(job.id)?.length
      ? lotLines.get(job.id)!
      : quote.map((l) => ({ qty: Number(l.quantity), hoursPerUnit: l.pricebook_item_id ? hoursPerUnit.get(l.pricebook_item_id) ?? null : null }))
    // Without reports:financials the price book's hours are never read, so only the job's own estimate is left.
    const est = laborEstimate(num(job.estimated_hours), access.withMoney ? sold : [])
    const words = wordsFor(fitted, service, false)
    // Another crew or sub with a live order here and no clock time: what part of the job this crew did is unknown.
    const clocked = new Set(s.cells.filter((c) => c.seconds > 0).map((c) => c.subId))
    const otherUnclocked = (stopsOf.get(job.id) ?? []).some(
      (w) =>
        w.work_order_type !== 'inspection' &&
        (w.assigned_sub_id
          ? w.assigned_sub_id !== p.crewId && !clocked.has(w.assigned_sub_id)
          : w.status === 'completed' && !(byJob.get(job.id) ?? []).some((e) => entryStops(e).some((st) => st.workOrderId === w.id)))
    )
    units.push({
      id: `${p.crewId}|job|${job.id}`,
      otherUnclocked,
      crewId: p.crewId,
      day: p.day,
      typeKey: `${trade ?? ''}|job`,
      manSeconds: man,
      onSiteSeconds: summarize(p.entries, job.id).onSiteSeconds,
      share: s.crewSeconds > 0 ? Math.min(1, man / s.crewSeconds) : 1,
      problem: problemOf(p.entries, man),
      size,
      estimate: est.hours !== null ? { hours: est.hours, source: est.source! } : null,
      ...words,
      placeId: job.property_id,
      place: prop?.address_text ?? job.address_text,
    })
  }

  for (const w of visits) {
    const entries = byVisit.get(w.id) ?? []
    const s = summarize(entries)
    const onIt = Array.from(new Set(entries.map((e) => e.subId!).filter((c) => crewSet.has(c))))
    const crewsOnIt = onIt.length ? onIt : w.assigned_sub_id && crewSet.has(w.assigned_sub_id) ? [w.assigned_sub_id] : []
    const plan = w.service_plan_id ? plans.get(w.service_plan_id) : undefined
    const trade = w.trade ?? plan?.trade ?? null
    const prop = w.property_id ? props.get(w.property_id) : undefined
    // The size: what was answered for this home on its plan, else the property's field, else the measured yard. A plan with
    // one answer was priced on it, whatever it is called. Several (house and driveway) count only if the service names exactly
    // one; a property field or yard only if it belongs to this service.
    const answers = (plan?.pricing_inputs ?? {}) as Record<string, unknown>
    const answered: Candidate[] = ((plan?.pricing as { fields?: Array<{ key?: string; label?: string }> } | null)?.fields ?? []).flatMap((f) => {
      const label = `${f.label ?? ''}`
      const u = sizeUnitOf(label) ?? sizeUnitOf(`${f.key ?? ''}`)
      const n = f.key ? num(answers[f.key]) : null
      return u && n !== null && n > 0 ? [{ unit: u.unit, value: n * u.times, noun: sizeWords(label).noun, own: true }] : []
    })
    const service = serviceWords(trade, trade ? tradeLabel(trade, trades) : null, plan?.name)
    const several = new Set(answered.map((c) => c.noun)).size > 1
    const onPlan = fitSize(answered, service)
    const named = !!onPlan?.noun && new RegExp(`\\b${onPlan.noun}`, 'i').test(service)
    const offPlan = () => fitSize([...customSizes(defs, 'property', prop?.custom_fields, false), ...yardSizes(w.property_id)], service)
    // One answer is the plan's size, unless its word is another kind of work's and the property has one that is this kind's.
    const only = answered.length === 1 ? (otherWork(answered[0].noun, service) ? offPlan() ?? answered[0] : answered[0]) : null
    const fitted = only ?? (several ? (named ? onPlan : null) : onPlan ?? offPlan())
    const size: Size | null = fitted ? { unit: fitted.unit, value: fitted.value } : null
    // A stop is called by the size's word only when the service is about that ("Mulch install" sized by beds stays a job).
    const words = wordsFor(fitted && fitSize([{ noun: fitted.noun, own: false }], service) ? fitted : null, service, true)
    // A visit's "Estimated hours" is clock time on site (as crew incentives read it), never man-hours.
    const onSiteHours = num(w.estimated_hours)
    const total = s.crewSeconds
    for (const crewId of crewsOnIt) {
      const mine = entries.filter((e) => e.subId === crewId)
      const man = s.cells.filter((c) => c.subId === crewId).reduce((t, c) => t + c.seconds, 0)
      const at = w.completed_at ? Date.parse(w.completed_at) : null
      const last = mine.length ? Math.max(...mine.map((e) => Date.parse(e.startedAt))) : null
      const day = last !== null ? localYmd(last, tz) : at !== null ? localYmd(at, tz) : w.scheduled_date
      if (!day || !inMonths(day)) continue
      const onSite = summarize(mine).onSiteSeconds
      // Two crews there one after the other split the visit's clock time; two there together each had all of it.
      const part = s.onSiteSeconds > 0 ? Math.min(1, onSite / s.onSiteSeconds) : 1
      units.push({
        id: `${crewId}|visit|${w.id}`,
        crewId,
        day,
        typeKey: `${trade ?? ''}|${plan?.template_id ?? plan?.name?.trim().toLowerCase() ?? w.work_order_type ?? ''}`,
        manSeconds: man,
        onSiteSeconds: onSite,
        share: total > 0 ? man / total : 1,
        problem: problemOf(mine, man),
        size,
        estimate: onSiteHours !== null && onSiteHours > 0 ? { hours: onSiteHours * part, source: 'job', site: true } : null,
        ...words,
        placeId: w.property_id,
        place: w.address ?? prop?.address_text ?? null,
      })
    }
  }

  // ── Days ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  const dayKey = (crewId: string, day: string) => `${crewId}|${day}`
  const workByDay = new Map<string, TimeEntry[]>()
  for (const e of work) push(workByDay, dayKey(e.subId!, localYmd(Date.parse(e.startedAt), tz)), e)
  const planned = new Map<string, Set<string>>()
  const weather = new Set<string>()
  const addPlanned = (w: Wo, day: string) => {
    if (!w.assigned_sub_id || w.status === 'cancelled' || RETURN_TYPES.includes(w.work_order_type ?? '') || w.work_order_type === 'inspection' || !isCrewWorkVisit(w.visit_step)) return
    const k = dayKey(w.assigned_sub_id, day)
    planned.set(k, (planned.get(k) ?? new Set()).add(w.id))
  }
  for (const w of Array.from(wos.values())) if (w.scheduled_date) addPlanned(w, w.scheduled_date)
  for (const m of moves) {
    const w = wos.get(m.work_order_id)
    if (!w) continue
    addPlanned(w, m.from_date)
    if (m.reason === 'weather' && w.assigned_sub_id) weather.add(dayKey(w.assigned_sub_id, m.from_date))
  }
  // A finished job with no time at all leaves its day short of a job: the day is not counted.
  const untimed = new Set(units.filter((u) => u.problem === 'no_time').map((u) => dayKey(u.crewId, u.day)))
  const days: CrewDay[] = []
  for (const key of Array.from(new Set([...Array.from(workByDay.keys()), ...Array.from(weather)]))) {
    const [crewId, day] = key.split('|')
    // Today is not over: it is in no per-day figure.
    if (!crewSet.has(crewId) || !inMonths(day) || day === today) continue
    const entries = workByDay.get(key) ?? []
    const people = Array.from(new Set(entries.map((e) => e.userId!)))
    const mine = people.flatMap((u) => personEntries.get(u) ?? [])
    const onDay = mine.filter((e) => localYmd(Date.parse(e.startedAt), tz) === day)
    const dirty = untimed.has(key) || entries.some((e) => !e.endedAt || badClock(e)) || onDay.some((e) => !e.endedAt || badClock(e))
    const on = mergeIntervals(people.flatMap((u) => stopWorkIntervals(entries.filter((e) => e.userId === u && e.endedAt).map(iv), personEntries.get(u) ?? [], { timeZone: tz, dayFirst })))
    let between = 0
    let other = 0
    if (on.length) {
      const span = { start: on[0].start, end: on[on.length - 1].end }
      const breaks = mergeIntervals(mine.filter((e) => e.kind === 'break' && e.endedAt).map(iv))
      const shifts = onDay.filter((e) => e.kind === 'shift' && e.endedAt).map(iv)
      const whole = { start: Math.min(span.start, ...shifts.map((s) => s.start)), end: Math.max(span.end, ...shifts.map((s) => s.end)) }
      // Breaks are in neither: they never count against a crew.
      between = totalSeconds(subtractIntervals(subtractIntervals([span], on), breaks))
      other = totalSeconds(subtractIntervals(subtractIntervals(clipIntervals([whole], whole.start, whole.end), [span]), breaks))
    }
    days.push({
      crewId,
      day,
      dirty,
      onJob: totalSeconds(on),
      between,
      other,
      stops: new Set(entries.flatMap((e) => entryStops(e).map((s) => s.workOrderId ?? s.jobId))).size,
      planned: planned.get(key)?.size ?? 0,
      weather: weather.has(key),
    })
  }

  // ── Return visits: go-back / warranty / punch-list work orders, and visits marked callback or redo ────────────────
  const returns = new Map<string, Map<string, number>>()
  const addReturn = (crewId: string, day: string) => {
    const m = returns.get(crewId) ?? new Map<string, number>()
    m.set(day.slice(0, 7), (m.get(day.slice(0, 7)) ?? 0) + 1)
    returns.set(crewId, m)
  }
  const didJob = new Map<string, CrewUnit>()
  for (const u of units) {
    const [, kind, id] = u.id.split('|')
    if (kind === 'job' && u.manSeconds >= (didJob.get(id)?.manSeconds ?? 0)) didJob.set(id, u)
  }
  // The visits that were done, to find the one a go-back with no job is about.
  const visitsDone = units.flatMap((u) => {
    const [, kind, id] = u.id.split('|')
    const w = kind === 'visit' ? wos.get(id) : undefined
    return w?.property_id ? [{ u, w }] : []
  })
  for (const r of returnOrders) {
    if (r.status === 'cancelled' || !r.created_at) continue
    const made = localYmd(Date.parse(r.created_at), tz)
    // Against the crew that did the work, never the one sent back. Not found = nobody.
    let crewId: string | undefined
    if (r.job_id) crewId = didJob.get(r.job_id)?.crewId
    else if (r.property_id) {
      const same = visitsDone.filter((v) => v.w.property_id === r.property_id && (!r.service_plan_id || v.w.service_plan_id === r.service_plan_id) && v.u.day <= made)
      const last = same.reduce((d, v) => (v.u.day > d ? v.u.day : d), '')
      // With no plan on the go-back, only one crew having worked the property settles it.
      const crews = new Set((r.service_plan_id ? same.filter((v) => v.u.day === last) : same).map((v) => v.u.crewId))
      if (crews.size === 1) crewId = Array.from(crews)[0]
    }
    if (crewId && crewSet.has(crewId)) addReturn(crewId, made)
  }
  try {
    const marks = await fetchSupabaseAllPages<{ work_order_id: string }>((from, to) => db.from('crew_visit_marks').select('work_order_id').eq('kind', 'callback').gte('marked_at', startIso).order('id').range(from, to))
    for (const m of marks) {
      const w = wos.get(m.work_order_id)
      const u = units.find((x) => x.id.endsWith(`|visit|${m.work_order_id}`) || (w?.job_id && x.id.endsWith(`|job|${w.job_id}`) && x.crewId === w.assigned_sub_id))
      if (u) addReturn(u.crewId, u.day)
    }
  } catch (e) {
    if (!isMissingTable(e as { code?: string })) throw e
  }

  const shown = access.only ? access.crews.filter((c) => access.only!.includes(c.id)) : access.crews
  return { crews: rankCrews(shown.map((crew) => crewCard({ crew, units, days, returns: returns.get(crew.id) ?? new Map(), months, self: access.leads.includes(crew.id), addresses: access.addresses, crewCount: access.crews.length }))) }
}
