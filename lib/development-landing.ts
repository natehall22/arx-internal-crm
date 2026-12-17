/**
 * The Development board's first view: four short lists (pure; the facts come from lib/lot-stage-db.ts).
 *  - ready, not scheduled: lots with open work that nobody has booked a day for.
 *  - today's lot work by crew: open crew rows booked for today, grouped by the crew they are assigned to.
 *  - behind or stuck: open work booked for a past day (behind), or nothing moved for N working days (stuck; N is the company's
 *    job catch-up "stuck days", default 7, lib/job-catch-up-settings.ts).
 *  - done, not invoiced: all crews done, no issued invoice yet.
 * "Moved" = a crew finished, a job started or finished, or a job or crew row was created. Booked days in the future are never stuck.
 * Trades are the company's own (labels passed in); nothing here names a work type.
 */
import { developmentBoardHref } from '@/lib/development-board'
import { jobIsDone, lotStage, lotWorkStage, type LotFacts } from '@/lib/lot-stage'
import { lotLabel } from '@/lib/properties'
import { crewLastDay, isTradeComplete } from '@/lib/job-trades'
import { workingDaysBetweenDateOnly } from '@/lib/schedule-window'

export type LandingLot = { propertyId: string; customerId: string; customerName: string; community: string; lot: string | null; address: string; facts: LotFacts }
export type LandingItem = { propertyId: string; label: string; builder: string; detail: string; href: string }
export type TodayCrew = { crewId: string | null; crewName: string; items: LandingItem[] }
export type Landing = { ready: LandingItem[]; today: TodayCrew[]; stuck: LandingItem[]; doneNotInvoiced: LandingItem[] }
export type LandingContext = { today: string; stuckDays: number; tradeLabel: (slug: string) => string; crewName: (subId: string) => string | null; toDay: (at: string) => string }

const naturally = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const dayText = (ymd: string) => `${MONTHS[Number(ymd.slice(5, 7)) - 1] ?? ''} ${Number(ymd.slice(8, 10))}`

const itemOf = (l: LandingLot, detail: string, jobId: string | null): LandingItem => ({
  propertyId: l.propertyId,
  label: lotLabel({ lot: l.lot, community: l.community }) ?? l.address,
  builder: l.customerName,
  detail,
  href: jobId ? `/ops/jobs/${jobId}` : developmentBoardHref(l.customerId, l.community),
})

type Open = { slug: string | null; date: string | null; /** Last booked day (a multi-day crew spans several). */ lastDay: string | null; started: boolean; jobId: string | null; subId: string | null }

/** The lot's unfinished work: open crew rows, and live jobs that are not done and have no crew rows yet. */
function openWork(f: LotFacts): Open[] {
  const crews = f.crews.filter((c) => c.status !== 'cancelled')
  const open: Open[] = crews.filter((c) => !isTradeComplete(c)).map((c) => ({ slug: c.trade, date: c.scheduled_date, lastDay: crewLastDay(c), started: c.status === 'in_progress', jobId: c.job_id, subId: c.assigned_sub_id ?? null }))
  for (const j of f.jobs) if (!jobIsDone(j, crews) && !crews.some((c) => c.job_id === j.id)) open.push({ slug: null, date: j.scheduled_date, lastDay: j.scheduled_date, started: j.status === 'in_progress', jobId: j.id, subId: null })
  return open
}

const firstJob = (f: LotFacts, open: Open[]) => open.find((o) => o.jobId)?.jobId ?? f.jobs[0]?.id ?? f.crews.find((c) => c.job_id)?.job_id ?? null

/** Last day something moved on the lot (company day), or null when nothing is dated. */
export function lastMovement(f: LotFacts, toDay: (at: string) => string): string | null {
  const stamps = [
    ...f.jobs.flatMap((j) => [j.created_at, j.started_at, j.completed_at]),
    ...f.crews.flatMap((c) => [c.created_at ?? null, c.completed_at]),
  ].filter((s): s is string => !!s)
  if (stamps.length === 0) return null
  return stamps.map(toDay).sort().pop() as string
}

/** Pure. Why a lot is behind or stuck, or null. */
export function stuckReason(f: LotFacts, ctx: Pick<LandingContext, 'today' | 'stuckDays' | 'tradeLabel' | 'toDay'>): string | null {
  const stage = lotStage(f)
  if (stage === 'done' || stage === 'mowing' || stage === 'invoiced' || stage === 'paid') return null
  const open = openWork(f)
  if (open.length === 0) return null
  // A crew already at work is not behind while its booked days still cover today; booked now or later is never stuck.
  const covers = (o: Open) => !!o.date && (o.date >= ctx.today || (o.started && !!o.lastDay && o.lastDay >= ctx.today))
  const late = open.filter((o) => o.date && !covers(o) && o.date < ctx.today).sort((a, b) => (a.date as string).localeCompare(b.date as string))[0]
  if (late) return `Behind: ${late.slug ? ctx.tradeLabel(late.slug) : 'Work'} was due ${dayText(late.date as string)}`
  if (open.some(covers)) return null
  const last = lastMovement(f, ctx.toDay)
  if (!last) return null
  const days = workingDaysBetweenDateOnly(last, ctx.today)
  return days >= ctx.stuckDays ? `Nothing for ${days} working days` : null
}

export function buildLanding(lots: readonly LandingLot[], ctx: LandingContext): Landing {
  const ready: LandingItem[] = []
  const stuck: LandingItem[] = []
  const doneNotInvoiced: LandingItem[] = []
  const byCrew = new Map<string, TodayCrew>()
  for (const l of lots) {
    const f = l.facts
    const work = lotWorkStage(f)
    const open = openWork(f)
    if (work === 'done') doneNotInvoiced.push(itemOf(l, 'All crews done, not invoiced', firstJob(f, open)))
    const stage = lotStage(f)
    if (open.length > 0 && stage !== 'done' && stage !== 'mowing') {
      const unbooked = open.filter((o) => !o.date)
      if (unbooked.length > 0) {
        const names = Array.from(new Set(unbooked.map((o) => (o.slug ? ctx.tradeLabel(o.slug) : 'Work'))))
        ready.push(itemOf(l, `${names.join(', ')} not scheduled`, unbooked[0].jobId))
      }
    }
    const why = stuckReason(f, ctx)
    if (why) stuck.push(itemOf(l, why, firstJob(f, open)))
    // Open crews booked today, and crews already at work whose booked days cover today.
    const onToday = open.filter((x) => x.date === ctx.today || (x.started && !!x.date && x.date < ctx.today && !!x.lastDay && x.lastDay >= ctx.today))
    for (const o of onToday) {
      const key = o.subId ?? ''
      const crew = byCrew.get(key) ?? { crewId: o.subId, crewName: (o.subId && ctx.crewName(o.subId)) || 'No crew assigned yet', items: [] }
      crew.items.push(itemOf(l, o.slug ? ctx.tradeLabel(o.slug) : 'Work', o.jobId))
      byCrew.set(key, crew)
    }
  }
  // Mowing route: today's visits of the lot's recurring plans, under the crew they are assigned to.
  for (const l of lots) {
    for (const v of l.facts.mowingToday ?? []) {
      const key = v.assigned_sub_id ?? ''
      const crew = byCrew.get(key) ?? { crewId: v.assigned_sub_id, crewName: (v.assigned_sub_id && ctx.crewName(v.assigned_sub_id)) || 'No crew assigned yet', items: [] }
      crew.items.push(itemOf(l, 'Mowing', null))
      byCrew.set(key, crew)
    }
  }
  const byLabel = (a: LandingItem, b: LandingItem) => naturally(a.builder, b.builder) || naturally(a.label, b.label)
  const today = Array.from(byCrew.values()).sort((a, b) => (a.crewId === null ? 1 : 0) - (b.crewId === null ? 1 : 0) || naturally(a.crewName, b.crewName))
  for (const c of today) c.items.sort(byLabel)
  return { ready: ready.sort(byLabel), today, stuck: stuck.sort(byLabel), doneNotInvoiced: doneNotInvoiced.sort(byLabel) }
}


/** The board's one slim row of chips: each is a named set of lots (never a list). Tapping one filters the board to those lots. */
export type LandingChipId = 'ready' | 'stuck' | 'today' | 'done'
export type LandingChip = { id: LandingChipId; label: string; count: number; propertyIds: ReadonlySet<string> }

const idsOf = (items: readonly LandingItem[]) => new Set(items.map((i) => i.propertyId))

/** Pure. Counts are lots (a lot on two crews today counts once). Order = the morning order: ready, stuck, today, to invoice. */
export function landingChips(landing: Landing): LandingChip[] {
  const today = new Set(landing.today.flatMap((c) => c.items.map((i) => i.propertyId)))
  const mk = (id: LandingChipId, ids: ReadonlySet<string>, text: (n: number) => string): LandingChip => ({ id, label: text(ids.size), count: ids.size, propertyIds: ids })
  return [
    mk('ready', idsOf(landing.ready), (n) => `${n} ready to schedule`),
    mk('stuck', idsOf(landing.stuck), (n) => `${n} stuck`),
    mk('today', today, (n) => `${n} today`),
    mk('done', idsOf(landing.doneNotInvoiced), (n) => `${n} to invoice`),
  ]
}

export function isLandingChipId(v: string | undefined | null): v is LandingChipId {
  return v === 'ready' || v === 'stuck' || v === 'today' || v === 'done'
}
