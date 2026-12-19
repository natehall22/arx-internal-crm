/**
 * The Development board: rows = lots, columns = the company's trades, each cell = that lot's crew for the trade
 * (not scheduled / a date / done). Pure and client-safe; the read is lib/development-board-db.ts.
 * "Needs <trade> next" = the first trade in the company's own order (org_trades.sort) that the lot has and has not finished.
 */
import type { AgreementStatus } from '@/lib/development-agreements'
import type { Landing } from '@/lib/development-landing'
import { budgetCountText, type LotBudget } from '@/lib/lot-budget'
import { jobIsDone, lotStage, developmentProgress, type DevelopmentProgress, type LotFacts, type LotStage } from '@/lib/lot-stage'
import { developmentKey } from '@/lib/properties'

/** The ONE address of the Developments board: one builder's development, one builder (development null), or one development across builders (customer null). */
export const developmentBoardHref = (customerId: string | null | undefined, development: string | null | undefined): string => {
  const q = [customerId ? `customer=${encodeURIComponent(customerId)}` : '', development ? `development=${encodeURIComponent(development)}` : ''].filter(Boolean).join('&')
  return q ? `/ops/developments?${q}` : '/ops/developments'
}

export type CellState = 'none' | 'not_scheduled' | 'scheduled' | 'done'
export type LotCell = { state: CellState; /** Day booked, or day done. YYYY-MM-DD */ date: string | null; jobId: string | null; /** The crew row (work order) the cell shows: the one tap-to-schedule opens. null = none, or the work is done. */ workOrderId: string | null }
export type BoardTrade = { slug: string; label: string }

export type BoardLot = {
  propertyId: string
  customerId: string
  customerName: string
  community: string
  lot: string | null
  address: string
  /** Any job on this lot (to open when the lot has no crew rows yet). */
  jobId: string | null
  cells: Record<string, LotCell>
  nextTrade: string | null
  /** The builder's PO # on the lot's job (null = none yet, or the lot has no job). Filled by the database side. */
  po: string | null
  /** The builder has "Requires a PO to invoice" on (lib/lot-jobs.ts). Only then is a missing PO shown ("PO needed"). Filled by the database side. */
  poRequired: boolean
  /** Work added to the lot and not yet invoiced, in cents. null = the person has no money access, or no work table yet. */
  workCents: number | null
  /** Where the lot stands: the ONE rule (lib/lot-stage.ts). */
  stage: LotStage
  /** Issued invoices' total on the lot, cents. null = the person may not see dollars. */
  invoicedCents: number | null
  /** The builder's budget on the lot's PO (lib/lot-budget.ts). Missing/null = not known, no money access, or no database column yet. Filled by the database side. */
  budget?: LotBudget | null
}

/** The ONE "this job is live" rule for crew rows on a property: not cancelled. ("Before you" also leaves out jobs already closed out.) */
export function jobIsCancelled(j: { status: string | null; cancelled_at: string | null }): boolean {
  return !!j.cancelled_at || j.status === 'cancelled'
}

export type BoardData = {
  trades: BoardTrade[]
  lots: BoardLot[]
  /** The lots matching the builder / development filter, before the screen cap. */
  total: number
  truncated: boolean
  /** Over the cap: the development the cut-off fell in (its lot count may be partial). `developmentKey` form. */
  partialKey?: string | null
  /** Development agreement status per builder + development (`agreementKey`); a key that is missing means "needed". */
  agreements: Record<string, AgreementStatus>
  /** May send a development agreement (contracts:send) / set PO numbers (jobs:edit) / see dollars (money access). */
  canSendAgreement: boolean
  canEditPo: boolean
  withMoney: boolean
  /** May make lot jobs / schedule and assign a crew from the board: both owners, admins and operations (canMakeLotJobs; scheduling also needs jobs:edit). */
  canMakeJobs: boolean
  canSchedule: boolean
  /** Builder PO budgets: null/missing = hidden (no money access, or migration 202612190040 not applied). `canEdit` = jobs:edit too. */
  budget?: { canEdit: boolean } | null
  /** The first view: four lists (lib/development-landing.ts), over the lots loaded. */
  landing: Landing
  /**
   * The development price-list picker: only for owners and admins (`canSetDevelopmentPriceList`); null for everyone else.
   * `byKey` = list id per `agreementKey` (builder|development); a missing key = the builder's own list. `ready` false = migration
   * 202612190010 is not applied (the picker says so and saves nothing).
   */
  priceLists?: { ready: boolean; options: Array<{ id: string; name: string; retired: boolean }>; byKey: Record<string, string>; customerList: Record<string, string | null> } | null
}

export type BoardProperty = { id: string; customer_id: string; community: string; lot: string | null; address_text: string }
export type BoardCrew = { id: string; job_id: string | null; property_id: string | null; trade: string | null; status: string; scheduled_date: string | null; completed_at: string | null; assigned_sub_id?: string | null; install_days?: number | string | null; created_at?: string | null }

const naturally = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })

/** Pure. `factsByProperty` = every live job and crew on each lot (lib/lot-stage-db.ts); `doneDay` turns a completed timestamp into the company's calendar day. */
export function buildBoard(
  properties: readonly BoardProperty[],
  factsByProperty: ReadonlyMap<string, LotFacts>,
  customerNames: ReadonlyMap<string, string>,
  trades: readonly BoardTrade[],
  doneDay: (at: string) => string
): BoardLot[] {
  const lots: BoardLot[] = properties.map((p) => {
    const facts = factsByProperty.get(p.id) ?? { jobs: [], crews: [], mowing: false }
    const mine = facts.crews.filter((c) => c.trade && c.status !== 'cancelled')
    const cells: Record<string, LotCell> = {}
    for (const t of trades) {
      const rows = mine.filter((c) => c.trade === t.slug)
      if (rows.length === 0) {
        cells[t.slug] = { state: 'none', date: null, jobId: null, workOrderId: null }
        continue
      }
      const open = rows.filter((c) => c.status !== 'completed')
      if (open.length > 0) {
        const booked = open.filter((c) => c.scheduled_date).sort((a, b) => (a.scheduled_date as string).localeCompare(b.scheduled_date as string))
        const pick = booked[0] ?? open[0]
        cells[t.slug] = { state: booked[0] ? 'scheduled' : 'not_scheduled', date: booked[0]?.scheduled_date ?? null, jobId: pick.job_id, workOrderId: pick.id }
      } else {
        const done = rows.filter((c) => c.completed_at).sort((a, b) => (a.completed_at as string).localeCompare(b.completed_at as string))
        const last = done[done.length - 1]
        cells[t.slug] = { state: 'done', date: last?.completed_at ? doneDay(last.completed_at) : null, jobId: (last ?? rows[0]).job_id, workOrderId: null }
      }
    }
    const next = trades.find((t) => cells[t.slug].state === 'not_scheduled' || cells[t.slug].state === 'scheduled')
    // Any job on the lot opens it, also one with no crew rows yet (an unfinished one first).
    const jobId = (facts.jobs.find((j) => !jobIsDone(j, mine)) ?? facts.jobs[0])?.id ?? mine.find((c) => c.job_id)?.job_id ?? null
    const cents = facts.jobs.map((j) => j.invoicedCents).filter((c): c is number => c != null)
    return {
      propertyId: p.id,
      customerId: p.customer_id,
      customerName: customerNames.get(p.customer_id) ?? 'Customer',
      community: p.community,
      lot: p.lot,
      address: p.address_text,
      jobId,
      cells,
      nextTrade: next?.slug ?? null,
      po: null,
      poRequired: false,
      workCents: null,
      stage: lotStage(facts),
      invoicedCents: cents.length ? cents.reduce((t, c) => t + c, 0) : null,
    }
  })
  return lots.sort((a, b) => naturally(a.customerName, b.customerName) || naturally(a.community, b.community) || naturally(a.lot ?? a.address, b.lot ?? b.address))
}

export type BoardFilters = { trade: string; needsNext: string }
export const NO_FILTERS: BoardFilters = { trade: '', needsNext: '' }

/** Pure. Builder and development are filtered by the database (lib/development-board-db.ts); here "trade" keeps lots that have that trade and "needs next" keeps lots whose next trade is it. */
export function filterLots(lots: readonly BoardLot[], f: BoardFilters, only?: ReadonlySet<string> | null): BoardLot[] {
  return lots.filter(
    (l) =>
      (!f.trade || l.cells[f.trade]?.state !== 'none') &&
      (!f.needsNext || l.nextTrade === f.needsNext) &&
      (!only || only.has(l.propertyId))
  )
}

export type DevelopmentGroup = {
  key: string
  customerId: string
  customerName: string
  development: string
  lots: BoardLot[]
  /** Per trade: lots that have the trade, and how many of those are done ("Sod 40/120 done"). */
  progress: Array<{ slug: string; label: string; done: number; total: number }>
  /** Sum of the lots' un-invoiced work (cents); null when no lot has a figure (no money access). */
  workCents: number | null
  /** Sum of the lots' issued invoices (cents); null without dollars access. */
  invoicedCents: number | null
}

/** Pure. Builder, then development (the default view): lot counts and per-trade progress. */
export function groupByBuilderAndDevelopment(lots: readonly BoardLot[], trades: readonly BoardTrade[]): DevelopmentGroup[] {
  const groups = new Map<string, DevelopmentGroup>()
  for (const l of lots) {
    const key = `${l.customerId}|${developmentKey(l.community)}`
    const g = groups.get(key) ?? { key, customerId: l.customerId, customerName: l.customerName, development: l.community, lots: [], progress: [], workCents: null, invoicedCents: null }
    g.lots.push(l)
    groups.set(key, g)
  }
  for (const g of Array.from(groups.values())) {
    g.progress = trades
      .map((t) => ({ slug: t.slug, label: t.label, total: g.lots.filter((l) => l.cells[t.slug].state !== 'none').length, done: g.lots.filter((l) => l.cells[t.slug].state === 'done').length }))
      .filter((p) => p.total > 0)
    const figures = g.lots.map((l) => l.workCents).filter((c): c is number => c != null)
    g.workCents = figures.length ? figures.reduce((t, c) => t + c, 0) : null
    const billed = g.lots.map((l) => l.invoicedCents).filter((c): c is number => c != null)
    g.invoicedCents = billed.length ? billed.reduce((t, c) => t + c, 0) : null
  }
  return Array.from(groups.values())
}

/** Pure. The company's trades that any of these lots actually has work in (company order). The detail grid shows only these. */
export function tradesUsed(lots: readonly BoardLot[], trades: readonly BoardTrade[]): BoardTrade[] {
  return trades.filter((t) => lots.some((l) => (l.cells[t.slug]?.state ?? 'none') !== 'none'))
}

export type GroupSummary = DevelopmentGroup & {
  /** Lots per stage and the bar (ACTIVE lots only: the board reads only those). */
  stages: DevelopmentProgress
  /** Per trade (company order): how many lots need it next. */
  needs: Array<{ slug: string; label: string; count: number }>
  /** Lots that have a job but no builder PO # yet, counted only for builders that require a PO. */
  poMissing: number
  /** Lots that have a job but no PO # yet, whatever the builder's setting (the "Add PO #" door for people who may set POs). */
  poBlank: number
  /** Any lot has crew work. */
  hasWork: boolean
  /** "3 lots low on budget · 1 over budget"; '' when none (unknown budgets never count). */
  budgetText: string
}

/** Pure. A development card's numbers: lots per stage, what is needed next per trade, lots needing a PO. */
export function summarizeGroup(g: DevelopmentGroup, trades: readonly BoardTrade[]): GroupSummary {
  return {
    ...g,
    stages: developmentProgress(g.lots),
    needs: trades.map((t) => ({ slug: t.slug, label: t.label, count: g.lots.filter((l) => l.nextTrade === t.slug).length })).filter((n) => n.count > 0),
    poMissing: g.lots.filter((l) => l.poRequired && l.jobId && !l.po).length,
    poBlank: g.lots.filter((l) => l.jobId && !l.po).length,
    hasWork: g.lots.some((l) => Object.values(l.cells).some((c) => c.state !== 'none')),
    budgetText: budgetCountText(g.lots.map((l) => l.budget)),
  }
}

/** Pure. "Final grade on 3 lots · Sod on 2 lots" (first two, then "+N more"); "All crews done"; "No crews yet". */
export function nextNeededText(s: Pick<GroupSummary, 'needs' | 'hasWork'>): string {
  if (s.needs.length === 0) return s.hasWork ? 'All crews done' : 'No crews yet'
  const parts = s.needs.slice(0, 2).map((n) => `${n.label} on ${n.count} lot${n.count === 1 ? '' : 's'}`)
  if (s.needs.length > 2) parts.push(`+${s.needs.length - 2} more`)
  return parts.join(' · ')
}

export type BuilderSection = { customerId: string; customerName: string; groups: GroupSummary[] }

/** Pure. Builder section headers with their developments underneath, in the order given (the board already sorts by builder then development). */
export function groupByBuilder(groups: readonly GroupSummary[]): BuilderSection[] {
  const out = new Map<string, BuilderSection>()
  for (const g of groups) {
    const s = out.get(g.customerId) ?? { customerId: g.customerId, customerName: g.customerName, groups: [] }
    s.groups.push(g)
    out.set(g.customerId, s)
  }
  return Array.from(out.values()).sort((a, b) => naturally(a.customerName, b.customerName))
}

/**
 * Pure. Which view the URL asks for, from the UNFILTERED groups: a chosen development (+ builder when given) that matches exactly one
 * group is the detail; none = "empty"; several (no builder given) = the list.
 */
export function pickDetailGroup<G extends { customerId: string; development: string }>(groups: readonly G[], customerId: string, development: string): { kind: 'detail'; group: G } | { kind: 'empty' } | { kind: 'list' } {
  if (!development) return { kind: 'list' }
  const hit = groups.filter((g) => developmentKey(g.development) === developmentKey(development) && (!customerId || g.customerId === customerId))
  if (hit.length === 1) return { kind: 'detail', group: hit[0] }
  return hit.length === 0 ? { kind: 'empty' } : { kind: 'list' }
}

const norm = (v: string | null | undefined) => (v ?? '').toLowerCase().replace(/\s+/g, ' ').trim()

/** Pure. Search over builder, development and lot (number or address). Blank matches everything. */
export function groupMatchesSearch(g: DevelopmentGroup, q: string): boolean {
  const n = norm(q)
  if (!n) return true
  return norm(g.customerName).includes(n) || norm(g.development).includes(n) || g.lots.some((l) => lotMatchesSearch(l, n))
}
export function lotMatchesSearch(l: BoardLot, q: string): boolean {
  const n = norm(q)
  return !n || norm(l.lot).includes(n) || norm(l.address).includes(n)
}

/** Pure. List view: keep developments that match the search and (when set) have a lot that needs that trade next and/or is in the tapped chip's lots (`only`, one lot meeting both). */
export function filterGroups(groups: readonly GroupSummary[], f: { q: string; needsNext: string; only?: ReadonlySet<string> | null }): GroupSummary[] {
  return groups.filter((g) => groupMatchesSearch(g, f.q) && (!f.needsNext && !f.only ? true : g.lots.some((l) => (!f.needsNext || l.nextTrade === f.needsNext) && (!f.only || f.only.has(l.propertyId)))))
}

/**
 * Job Board column: a builder's lots in one development, two or more in the same stage, become ONE entry (placed where its
 * first lot sorts); everything else stays one card per job, in the same order. Two builders in one development stay separate.
 */
export type BoardColumnEntry<J> = { kind: 'job'; job: J } | { kind: 'development'; key: string; name: string; customerId: string | null; builder: string | null; jobs: J[] }
export function groupColumnByDevelopment<J extends { id: string; development?: { name: string; key: string; customerId?: string | null } | null; customer?: { id: string; name: string } | null }>(jobs: readonly J[]): BoardColumnEntry<J>[] {
  // Builder = the lot's owner (the property's customer, what /ops/developments filters by); else the job's customer.
  const builderId = (j: J) => j.development?.customerId ?? j.customer?.id ?? null
  const groupKey = (j: J) => (j.development ? `${builderId(j) ?? ''}|${j.development.key}` : null)
  const counts = new Map<string, number>()
  for (const j of jobs) {
    const k = groupKey(j)
    if (k) counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  const out: BoardColumnEntry<J>[] = []
  const placed = new Map<string, Extract<BoardColumnEntry<J>, { kind: 'development' }>>()
  for (const j of jobs) {
    const k = groupKey(j)
    if (!k || (counts.get(k) ?? 0) < 2) {
      out.push({ kind: 'job', job: j })
      continue
    }
    const g = placed.get(k)
    if (g) {
      g.jobs.push(j)
      continue
    }
    const entry = { kind: 'development' as const, key: k, name: j.development!.name, customerId: builderId(j), builder: j.customer?.name ?? null, jobs: [j] }
    placed.set(k, entry)
    out.push(entry)
  }
  return out
}
