/**
 * The in-house Builders view (Sell → Builders): pure shaping, client-safe. Staff only; there is no builder login.
 *
 * Who is a builder: `isBuilderCustomer` (lib/builder-customer.ts, the new-build category with property tools on). Where a lot stands:
 * `lotStage` / `developmentProgress` (lib/lot-stage.ts), the same rule as the Developments board and the lot job page. Nothing here is a
 * second rule: this file only arranges those answers into builder → developments → lots → jobs.
 *
 * - A lot = an ACTIVE property of the builder. With a development name it sits under that development (first spelling kept, matched by
 *   `developmentKey`); without one it is shown at the builder level ("lots without a development").
 * - A job with no property, or on a property the builder no longer services, is shown at the builder level ("jobs without a lot").
 * - "% done" = `developmentProgress(...).percent` over the lots of developments (the board's percent), never a count of jobs.
 */
import { jobIsDone, lotStage, developmentProgress, LOT_STAGE_LABELS, type LotFacts, type LotStage } from '@/lib/lot-stage'
import { developmentKey, lotLabel } from '@/lib/properties'
import { isTradeComplete } from '@/lib/job-trades'

export type BuilderStatus = 'active' | 'prospect'
export const BUILDER_STATUS_LABELS: Record<BuilderStatus, string> = { active: 'Active', prospect: 'Prospect' }

/** Active = the builder has at least one live (not cancelled) job; otherwise a prospect. */
export function builderStatusOf(liveJobCount: number): BuilderStatus {
  return liveJobCount > 0 ? 'active' : 'prospect'
}

/** `capped` = the unpaid list hit its read cap: the amount is a floor (shown "$X+"). */
export type BuilderMoney = { owedCents: number; overdueCents: number; count: number; capped?: boolean }

export type BuilderCard = {
  id: string
  name: string
  status: BuilderStatus
  developmentCount: number
  lotCount: number
  /** Whole percent of development lots finished (developmentProgress). null = no lots yet. */
  percentDone: number | null
  /** A deal-scoped viewer (closer): lots exist, progress is not shown (production). */
  progressHidden?: boolean
  /** The board's cap cut this builder's lots short: counts are a floor. */
  lotsShort?: boolean
  /** Office / owners only (decided on the server). Missing = the viewer may not see money; null = it could not be read. */
  owes?: BuilderMoney | null
}

const naturally = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })

/** One builder card from the board's lots (each already carries its stage). Lots must be the builder's ACTIVE development lots. */
export function builderCardOf(b: { id: string; name: string | null; liveJobCount: number }, lots: ReadonlyArray<{ community: string; stage: LotStage }>): Omit<BuilderCard, 'owes'> {
  const devs = new Set(lots.map((l) => developmentKey(l.community)).filter(Boolean))
  return {
    id: b.id,
    name: b.name?.trim() || 'Builder',
    status: builderStatusOf(b.liveJobCount),
    developmentCount: devs.size,
    lotCount: lots.length,
    percentDone: lots.length ? developmentProgress(lots).percent : null,
  }
}

export const countWord = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

// ---------------------------------------------------------------------------------------------------------------------------------
// The drill-down (builder → developments → lots → jobs)
// ---------------------------------------------------------------------------------------------------------------------------------

export type DrillProperty = { id: string; community: string | null; lot: string | null; address_text: string; label?: string | null; active: boolean }
export type DrillJob = { id: string; job_number: string | null; property_id: string | null; status: string | null; scheduled_date: string | null; started_at?: string | null; completed_at: string | null; created_at?: string | null }

export type JobRow = {
  id: string
  /** "Job 26-0040" (or "Job" when it has no number). */
  name: string
  /** What is on it and when: "Sod · Tue, Dec 22", "Not scheduled". */
  detail: string
  stage: LotStage
  stageLabel: string
  /** Exists only: the viewer may not see this job's production (number, work, dates, stage are blanked; no link). */
  hidden?: boolean
}
/** `stageHidden` = a job on the lot is hidden from this viewer, so the lot's stage is not shown. */
export type LotRow = { propertyId: string; name: string; address: string; stage: LotStage; stageLabel: string; jobs: JobRow[]; detail: string; stageHidden?: boolean }
/** `percentDone` null = hidden (a lot in it has a job this viewer may not see). */
export type DevelopmentRow = { key: string; name: string; lots: LotRow[]; percentDone: number | null; detail: string }

export type BuilderDrill = {
  developments: DevelopmentRow[]
  /** Active lots with no development name. */
  lotsWithoutDevelopment: LotRow[]
  /** Live jobs with no property, or on a property that is not one of the builder's active lots. */
  jobsWithoutLot: JobRow[]
  /** developmentProgress over every development lot (null = no development lots). */
  percentDone: number | null
}

type Labels = { trade: (slug: string) => string; day: (ymd: string) => string }

/** THIS job's own stage: the lot rule over just this job's facts (the lot job page's stepper does the same). */
function jobStage(job: DrillJob, facts: LotFacts | undefined): LotStage {
  const own = facts?.jobs.filter((j) => j.id === job.id) ?? []
  if (own.length > 0) return lotStage({ jobs: own, crews: (facts?.crews ?? []).filter((c) => c.job_id === job.id), mowing: false })
  // A job not on one of the lots (no property): the same rule over the job's own row (no crews read, no money).
  return lotStage({ jobs: [{ id: job.id, status: job.status, scheduled_date: job.scheduled_date, started_at: job.started_at ?? null, completed_at: job.completed_at, created_at: job.created_at ?? null, invoiced: false, paid: false, invoicedCents: null }], crews: [], mowing: false })
}

function jobRowOf(job: DrillJob, facts: LotFacts | undefined, labels: Labels): JobRow {
  const crews = (facts?.crews ?? []).filter((c) => c.job_id === job.id && c.status !== 'cancelled')
  const trades = Array.from(new Set(crews.map((c) => c.trade).filter((t): t is string => !!t))).map(labels.trade)
  const next = crews.filter((c) => !isTradeComplete(c) && c.scheduled_date).map((c) => c.scheduled_date as string).sort()[0] ?? null
  const fact = facts?.jobs.find((j) => j.id === job.id)
  const done = fact ? jobIsDone(fact, crews) : false
  const when = done ? null : next ? labels.day(next) : job.scheduled_date ? labels.day(job.scheduled_date) : 'Not scheduled'
  const stage = jobStage(job, facts)
  return { id: job.id, name: job.job_number ? `Job ${job.job_number}` : 'Job', detail: [trades.join(', '), when].filter(Boolean).join(' · ') || LOT_STAGE_LABELS[stage], stage, stageLabel: LOT_STAGE_LABELS[stage] }
}

function lotRowOf(p: DrillProperty, jobs: DrillJob[], facts: LotFacts | undefined, labels: Labels): LotRow {
  const rows = jobs.map((j) => jobRowOf(j, facts, labels)).sort((a, b) => naturally(a.name, b.name))
  const stage = lotStage(facts ?? { jobs: [], crews: [], mowing: false })
  const lotOnly = p.lot?.trim() ? lotLabel({ lot: p.lot }) : null
  const nextJob = rows.find((r) => r.stage !== 'done' && r.stage !== 'invoiced' && r.stage !== 'paid' && r.stage !== 'mowing')
  return {
    propertyId: p.id,
    name: lotOnly ?? (p.label?.trim() || p.address_text || 'Lot'),
    address: p.address_text,
    stage,
    stageLabel: LOT_STAGE_LABELS[stage],
    jobs: rows,
    detail: rows.length === 0 ? 'No job yet' : `${countWord(rows.length, 'job')}${nextJob ? ` · next: ${nextJob.detail}` : ''}`,
  }
}

/**
 * Pure: arrange a builder's properties, live jobs and lot facts (lib/lot-stage-db.ts `loadLotFacts`, keyed by property id) into the
 * drill-down. `jobs` must already be live (not cancelled) and belong to the builder.
 */
export function shapeBuilderDrill(properties: readonly DrillProperty[], jobs: readonly DrillJob[], facts: ReadonlyMap<string, LotFacts>, labels: Labels): BuilderDrill {
  const lots = properties.filter((p) => p.active)
  const lotIds = new Set(lots.map((p) => p.id))
  const jobsByLot = new Map<string, DrillJob[]>()
  const loose: DrillJob[] = []
  for (const j of jobs) {
    if (j.property_id && lotIds.has(j.property_id)) jobsByLot.set(j.property_id, [...(jobsByLot.get(j.property_id) ?? []), j])
    else loose.push(j)
  }
  // A live job the facts found on the lot but the builder's own job read did not (another customer's job on the lot) is not this
  // builder's: only the builder's jobs are listed. The lot's stage still counts every live job on it (the board's rule).
  const groups = new Map<string, { name: string; lots: LotRow[] }>()
  const noDev: LotRow[] = []
  for (const p of lots) {
    const row = lotRowOf(p, jobsByLot.get(p.id) ?? [], facts.get(p.id), labels)
    const key = developmentKey(p.community)
    if (!key) {
      noDev.push(row)
      continue
    }
    const g = groups.get(key) ?? { name: String(p.community).replace(/\s+/g, ' ').trim(), lots: [] }
    g.lots.push(row)
    groups.set(key, g)
  }
  const developments: DevelopmentRow[] = Array.from(groups.entries())
    .map(([key, g]) => {
      const sorted = g.lots.sort((a, b) => naturally(a.name, b.name))
      return { key, name: g.name, lots: sorted, percentDone: developmentProgress(sorted).percent, detail: countWord(sorted.length, 'lot') }
    })
    .sort((a, b) => naturally(a.name, b.name))
  const devLots = developments.flatMap((d) => d.lots)
  return {
    developments,
    lotsWithoutDevelopment: noDev.sort((a, b) => naturally(a.name, b.name)),
    jobsWithoutLot: loose.map((j) => jobRowOf(j, undefined, labels)).sort((a, b) => naturally(a.name, b.name)),
    percentDone: devLots.length ? developmentProgress(devLots).percent : null,
  }
}

/**
 * Pure: blank every job the viewer may not see the production of (owner decision for closers: "show it exists, no details"). A lot with
 * such a job loses its stage; a development / the builder with such a lot loses its percent. `visible` = job ids the viewer may see.
 */
export function redactDrill(d: BuilderDrill, visible: ReadonlySet<string>): BuilderDrill {
  let n = 0
  const job = (j: JobRow): JobRow => (visible.has(j.id) ? j : { id: `hidden-${++n}`, name: 'Job', detail: 'Details are for the job’s team', stage: 'not_started', stageLabel: '', hidden: true })
  const lot = (l: LotRow): LotRow => {
    const jobs = l.jobs.map(job)
    return jobs.some((j) => j.hidden) ? { ...l, jobs, stage: 'not_started', stageLabel: '', stageHidden: true, detail: countWord(jobs.length, 'job') } : { ...l, jobs }
  }
  const developments = d.developments.map((dev) => {
    const lots = dev.lots.map(lot)
    return { ...dev, lots, percentDone: lots.some((l) => l.stageHidden) ? null : dev.percentDone }
  })
  const lotsWithoutDevelopment = d.lotsWithoutDevelopment.map(lot)
  const anyHidden = developments.some((x) => x.percentDone === null && x.lots.length > 0)
  return { developments, lotsWithoutDevelopment, jobsWithoutLot: d.jobsWithoutLot.map(job), percentDone: anyHidden ? null : d.percentDone }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Contacts (supers per community, purchasing, AP). Stored in customers.contacts (jsonb array, migration 202612220050, NOT applied).
// Before the migration, or when none are saved, the builder's own name / phone / email is the one contact.
// ---------------------------------------------------------------------------------------------------------------------------------

export type BuilderContact = { name: string; role: string | null; development: string | null; phone: string | null; email: string | null }

const text = (v: unknown, max = 120): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)

/** Only the shape the column is meant to hold: an array of objects with at least a name, phone or email. Anything else is ignored. */
export function parseBuilderContacts(raw: unknown): BuilderContact[] {
  if (!Array.isArray(raw)) return []
  const out: BuilderContact[] = []
  for (const r of raw.slice(0, 50)) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) continue
    const o = r as Record<string, unknown>
    const c = { name: text(o.name) ?? '', role: text(o.role, 60), development: text(o.development), phone: text(o.phone, 40), email: text(o.email, 200) }
    if (!c.name && !c.phone && !c.email) continue
    out.push({ ...c, name: c.name || c.email || c.phone || '' })
  }
  return out
}

/** The contacts to show: the saved list, else the builder's one contact on the customer row (nothing at all = empty). */
export function builderContactsOf(customer: { name: string | null; phone: string | null; email: string | null; contacts?: unknown }): BuilderContact[] {
  const saved = parseBuilderContacts(customer.contacts)
  if (saved.length) return saved
  const phone = text(customer.phone, 40)
  const email = text(customer.email, 200)
  if (!phone && !email) return []
  return [{ name: text(customer.name) ?? 'Main contact', role: null, development: null, phone, email }]
}
