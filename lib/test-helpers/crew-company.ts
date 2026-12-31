/** Made-up lawn / wash companies for the crew coaching tests: visits on plans with sizes, two-person crews, the time clock. */
export const ORG = 'aaaaaaaa-0000-4000-8000-000000000001'
export const OTHER = 'bbbbbbbb-0000-4000-8000-000000000002'
type Row = Record<string, unknown>
export type Seed = Record<string, Row[]>

export type Stop = {
  /** Size answered on the plan; null = nobody added it. */
  sqft: number | null
  /** Minutes on site. */
  min: number
  /** Minutes from the end of the stop before (or from the start of the day). */
  gap?: number
}
export type DayOpts = { org?: string; crew: string; day: string; stops: Stop[]; people?: number; startHour?: number; utcOffset?: number; trade?: string; service?: string; label?: string }

export function emptySeed(): Seed {
  return {
    orgs: [{ id: ORG, timezone: 'America/New_York', settings: {} }, { id: OTHER, timezone: 'America/New_York', settings: {} }],
    sub_contractors: [], crew_members: [], users: [], time_entries: [], work_orders: [], service_plans: [], properties: [],
    production_jobs: [], org_trades: [], work_order_moves: [], crew_visit_marks: [], custom_field_definitions: [], area_measurements: [],
    lot_work_lines: [], proposal_line_items: [], proposals: [], pricebook_items: [],
  }
}

export function addCrew(seed: Seed, id: string, name: string, org = ORG) {
  seed.sub_contractors.push({ id, org_id: org, company_name: name, active: true, tracks_time: true })
}

let n = 0
const next = (p: string) => `${p}-${++n}`
const iso = (day: string, minutes: number, utcOffset: number) => new Date(Date.parse(`${day}T00:00:00Z`) + (minutes + utcOffset * 60) * 60_000).toISOString()

/** One crew's day of plan visits, each finished and clocked by everyone on the crew. Returns the visit ids. */
export function addDay(seed: Seed, o: DayOpts): string[] {
  const org = o.org ?? ORG
  const people = Array.from({ length: o.people ?? 2 }, (_, i) => `${o.crew}-p${i + 1}`)
  let at = (o.startHour ?? 8) * 60
  const off = o.utcOffset ?? 5
  const ids: string[] = []
  for (const s of o.stops) {
    at += s.gap ?? 10
    const id = next('wo')
    const plan = next('plan')
    const property = next('prop')
    ids.push(id)
    seed.properties.push({ id: property, org_id: org, address_text: `${n} Cedar St` })
    seed.service_plans.push({
      id: plan, org_id: org, name: o.service ?? 'Weekly mowing', trade: o.trade ?? 'lawn', template_id: `tmpl-${o.service ?? 'mow'}`,
      pricing: { fields: [{ key: 'size', label: o.label ?? 'Lawn size (sq ft)' }] }, pricing_inputs: s.sqft ? { size: s.sqft } : {},
    })
    seed.work_orders.push({
      id, org_id: org, job_id: null, trade: o.trade ?? 'lawn', status: 'completed', work_order_type: 'service_visit', visit_step: 'service',
      assigned_sub_id: o.crew, scheduled_date: o.day, completed_at: iso(o.day, at + s.min, off), created_at: iso(o.day, 0, off),
      estimated_hours: null, service_plan_id: plan, property_id: property, address: `${n} Cedar St`,
    })
    for (const u of people) {
      seed.time_entries.push({
        id: next('te'), org_id: org, user_id: u, sub_id: o.crew, work_order_id: id, production_job_id: null, kind: 'work',
        started_at: iso(o.day, at, off), ended_at: iso(o.day, at + s.min, off), source: 'lead_tap', end_source: 'lead_tap', removed_at: null, needs_review: false,
      })
    }
    at += s.min
  }
  return ids
}

/** "2026-06-01" + the first `count` Monday–Friday days of that month. */
export function weekdays(month: string, count: number): string[] {
  const out: string[] = []
  for (let d = 1; out.length < count && d <= 31; d++) {
    const day = `${month}-${String(d).padStart(2, '0')}`
    const w = new Date(`${day}T12:00:00Z`).getUTCDay()
    if (w !== 0 && w !== 6) out.push(day)
  }
  return out
}
