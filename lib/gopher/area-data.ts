/**
 * What the area watcher reads (server only; read-only). Everything is company scoped (`orgDb`) and no location is ever looked up from
 * an address: a home is placed only from coordinates the CRM already stores — the job's own, else its property's, its project's, its
 * deal's, its lead's.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { NEW_BUILD_CATEGORY } from '@/lib/builder-customer'
import { pointInAnyExteriorRing, exteriorRingsFromGeoJSON } from '@/lib/canvass-territory-geometry'
import { FINISHED_JOB_STATUSES } from '@/lib/crew-access-window'
import { coord } from '@/lib/crew-flow'
import { knockIsDoor } from '@/lib/door-counts'
import type { AreaDoors, AreaFinding, LeftOutJob, LocatedFrom, WorkStop } from '@/lib/gopher/area-watcher'
import { GOPHER, GOPHER_LOAD_WEEKS } from '@/lib/gopher/settings'
import { CANCELLED_JOB_STATUS } from '@/lib/job-status'
import { milesBetween } from '@/lib/route-order'
import { addDaysYmd, propertyAddressKey, SERVICE_STEP, ymdInZone } from '@/lib/service-plans'
import { orgDb } from '@/lib/supabase/org-db'
import { fetchSupabaseAllPages, selectIn } from '@/lib/supabase-fetch-all-pages'

type Row = Record<string, any>

const uniq = (ids: unknown[]): string[] => Array.from(new Set(ids.filter((x): x is string => typeof x === 'string' && !!x)))
const byId = (rows: Row[]) => new Map(rows.map((r) => [r.id as string, r]))

const JOB_COLS = 'id, status, address_text, lat, lng, category, customer_id, property_id, lot_property_id, project_id, scheduled_date, started_at, completed_at'

const STARTED_STATUSES: readonly string[] = [...FINISHED_JOB_STATUSES, 'in_progress']

/** The day a crew was at the job, or is due: the install day once it has passed, else the day it was started / finished. Null = it cannot be counted. */
export function jobDay(j: Row, today: string, timeZone: string): { day: string; done: boolean } | null {
  const started = STARTED_STATUSES.includes(j.status)
  const day = (j.scheduled_date as string | null)?.slice(0, 10) ?? null
  if (started) {
    // The install day wins over the day the job was closed out, which can be weeks later.
    if (day && day <= today) return { day, done: true }
    const at = j.started_at ?? j.completed_at
    return at ? { day: ymdInZone(new Date(at), timeZone), done: true } : null
  }
  return day && day >= today && j.status !== 'on_hold' ? { day, done: false } : null
}

export async function loadWorkStops(admin: SupabaseClient, orgId: string, o: { today: string; timeZone: string; companyAddress: string | null; projectTools: boolean }): Promise<{ stops: WorkStop[]; leftOut: LeftOutJob[] }> {
  const db = orgDb(admin, orgId)
  const since = addDaysYmd(o.today, 1 - 7 * GOPHER_LOAD_WEEKS)
  const last = addDaysYmd(o.today, 7 * GOPHER.recentWeeks)
  const [datedJobs, undatedJobs, orders] = await Promise.all([
    fetchSupabaseAllPages<Row>((a, b) =>
      db.from('production_jobs').select(JOB_COLS).neq('status', CANCELLED_JOB_STATUS).or(`scheduled_date.gte.${since},started_at.gte.${since},completed_at.gte.${since}`).order('id').range(a, b)
    ),
    // Worked on, with no date at all: counted as left out, never silently missing.
    fetchSupabaseAllPages<Row>((a, b) =>
      db.from('production_jobs').select(JOB_COLS).in('status', [...STARTED_STATUSES]).is('scheduled_date', null).is('started_at', null).is('completed_at', null).order('id').range(a, b)
    ),
    fetchSupabaseAllPages<Row>((a, b) =>
      db.from('work_orders').select('id, status, scheduled_date, address, city, state, zip, property_id, job_id, customer_id, visit_step').gte('scheduled_date', since).lte('scheduled_date', last).not('status', 'in', '(cancelled,skipped)').order('id').range(a, b)
    ),
  ])
  const recentJobs = [...datedJobs, ...undatedJobs]
  // Crew work on a job: the job carries the address, the location and whether it was cancelled.
  const jobs = byId(recentJobs)
  const missing = uniq(orders.map((r) => r.job_id)).filter((id) => !jobs.has(id))
  for (const j of await selectIn<Row>(missing, (ids) => db.from('production_jobs').select(JOB_COLS).in('id', ids))) jobs.set(j.id, j)

  const allJobs = Array.from(jobs.values())
  const projects = byId(await selectIn<Row>(uniq(allJobs.map((j) => j.project_id)), (ids) => db.from('projects').select('id, lat, lng, customer_id, opportunity_id, lead_id').in('id', ids)))
  const deals = byId(await selectIn<Row>(uniq(Array.from(projects.values()).map((p) => p.opportunity_id)), (ids) => db.from('opportunities').select('id, lat, lng, lead_id').in('id', ids)))
  const customerOf = (r: Row): string | null => r.customer_id ?? projects.get(r.project_id)?.customer_id ?? null
  const [props, leads, customers] = await Promise.all([
    selectIn<Row>(uniq([...allJobs.flatMap((j) => [j.property_id, j.lot_property_id]), ...orders.map((r) => r.property_id)]), (ids) => db.from('properties').select('id, customer_id, address_text, city, zip, lat, lng, community, lot').in('id', ids)).then(byId),
    selectIn<Row>(uniq([...Array.from(projects.values()), ...Array.from(deals.values())].map((r) => r.lead_id)), (ids) => db.from('leads').select('id, lat, lng').in('id', ids)).then(byId),
    selectIn<Row>(uniq([...allJobs.map(customerOf), ...orders.map((r) => r.customer_id)]), (ids) => db.from('customers').select('id, category').in('id', ids)).then(byId),
  ])

  const own = propertyAddressKey(o.companyAddress)
  const make = (kind: WorkStop['kind'], when: { day: string; done: boolean }, job: Row | null, order: Row | null): WorkStop | null => {
    const prop = props.get(job?.lot_property_id) ?? props.get(order?.property_id ?? job?.property_id) ?? null
    const project = projects.get(job?.project_id) ?? null
    const deal = deals.get(project?.opportunity_id) ?? null
    const lead = leads.get(project?.lead_id ?? deal?.lead_id) ?? null
    const from = ([['job', job], ['property', prop], ['project', project], ['deal', deal], ['lead', lead]] as Array<[LocatedFrom, Row | null]>).find(([, r]) => {
      const p = r ? coord(r.lat, r.lng) : null
      return p && (p.lat !== 0 || p.lng !== 0)
    })
    const customerId = order?.customer_id ?? (job ? customerOf(job) : null) ?? prop?.customer_id ?? null
    const customerCategory = customers.get(customerId ?? '')?.category ?? null
    const address = String(prop?.address_text || job?.address_text || [order?.address, order?.city, [order?.state, order?.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ') || '').trim()
    const key = propertyAddressKey(address)
    // The company's own yard or office is not a customer's home.
    if (own.length >= 8 && key.length >= 8 && (key.startsWith(own) || own.startsWith(key))) return null
    return {
      kind,
      ...when,
      address,
      fallbackKey: `${prop ? 'property' : kind}:${prop?.id ?? job?.id ?? order?.id}`,
      customerId,
      point: from ? coord(from[1]!.lat, from[1]!.lng) : null,
      locatedFrom: from ? from[0] : null,
      neighborhood: prop?.community ?? null,
      city: prop?.city ?? order?.city ?? null,
      zip: prop?.zip ?? order?.zip ?? null,
      builderLot: !!job?.lot_property_id || !!String(prop?.lot ?? '').trim() || (o.projectTools && customerCategory === NEW_BUILD_CATEGORY),
      jobCategory: job?.category ?? null,
      customerCategory,
    }
  }

  const stops: Array<WorkStop | null> = []
  const leftOut: LeftOutJob[] = []
  const crewWasThere = new Set(orders.filter((r) => r.job_id && r.status === 'completed').map((r) => r.job_id))
  for (const j of recentJobs) {
    const when = jobDay(j, o.today, o.timeZone)
    if (when) stops.push(make('job', when, j, null))
    else if (j.status !== 'on_hold' && !crewWasThere.has(j.id)) {
      const s = make('job', { day: o.today, done: false }, j, null)
      if (s && !s.builderLot) leftOut.push({ why: STARTED_STATUSES.includes(j.status) ? 'no_date' : 'not_marked_done', jobCategory: s.jobCategory, customerCategory: s.customerCategory })
    }
  }
  for (const r of orders) {
    // A plan's follow-up step (a call, a check by one person) is not crew work.
    if ((r.visit_step ?? SERVICE_STEP) !== SERVICE_STEP) continue
    const job = r.job_id ? jobs.get(r.job_id) ?? null : null
    if (r.job_id && (!job || job.status === CANCELLED_JOB_STATUS)) continue
    const day = String(r.scheduled_date).slice(0, 10)
    if (r.status === 'completed' ? day <= o.today : day >= o.today) stops.push(make('visit', { day, done: r.status === 'completed' }, job, r))
  }
  return { stops: stops.filter((s): s is WorkStop => !!s), leftOut }
}

const MILES_PER_DEGREE = 69

/** Doors logged inside the area lately (distinct pins; bulk imports are not doors) and whose work area it already is. */
export async function loadAreaDoors(admin: SupabaseClient, orgId: string, area: Pick<AreaFinding, 'center' | 'radiusMiles'>, o: { now: Date; timeZone: string }): Promise<AreaDoors> {
  const db = orgDb(admin, orgId)
  const { lat, lng } = area.center
  const dLat = area.radiusMiles / MILES_PER_DEGREE
  const dLng = dLat / Math.max(0.1, Math.cos((lat * Math.PI) / 180))
  const pins = await fetchSupabaseAllPages<Row>((a, b) => db.from('leads').select('id, lat, lng').gte('lat', lat - dLat).lte('lat', lat + dLat).gte('lng', lng - dLng).lte('lng', lng + dLng).order('id').range(a, b))
  const inside = pins.filter((p) => {
    const at = coord(p.lat, p.lng)
    return at && milesBetween(at, area.center) <= area.radiusMiles
  })
  const since = new Date(o.now.getTime() - GOPHER.knockDays * 86_400_000).toISOString()
  const doors = new Set<string>()
  const days = new Set<string>()
  const people = new Set<string>()
  let last: string | null = null
  const ids = uniq(inside.map((p) => p.id))
  for (let i = 0; i < ids.length; i += 100) {
    const part = ids.slice(i, i + 100)
    const knocks = await fetchSupabaseAllPages<Row>((a, b) => db.from('canvass_knocks').select('id, lead_id, user_id, source, disposition, created_at').in('lead_id', part).gte('created_at', since).order('id').range(a, b))
    for (const k of knocks) {
      if (!knockIsDoor({ source: k.source, disposition: k.disposition }, 'pay')) continue
      doors.add(k.lead_id)
      days.add(ymdInZone(new Date(k.created_at), o.timeZone))
      if (k.user_id) people.add(k.user_id)
      if (!last || Date.parse(k.created_at) > Date.parse(last)) last = k.created_at
    }
  }
  return { doors: doors.size, days: days.size, people: people.size, lastDay: last ? ymdInZone(new Date(last), o.timeZone) : null, workArea: await assignedWorkArea(admin, orgId, area.center) }
}

/** The work area (canvass territory) that holds this point and who it is assigned to; null when none is assigned. */
async function assignedWorkArea(admin: SupabaseClient, orgId: string, at: { lat: number; lng: number }): Promise<AreaDoors['workArea']> {
  const db = orgDb(admin, orgId)
  const { data, error } = await db.from('canvass_territories').select('id, name, boundary_geojson')
  if (error) throw new Error(`work areas: ${error.message}`)
  for (const t of ((data ?? []) as Row[]).filter((r) => pointInAnyExteriorRing(at.lng, at.lat, exteriorRingsFromGeoJSON(r.boundary_geojson)))) {
    const [people, teams] = await Promise.all([admin.from('canvass_territory_users').select('user_id').eq('territory_id', t.id), admin.from('canvass_territory_teams').select('team_id').eq('territory_id', t.id)])
    if (people.error || teams.error) throw new Error(`work area people: ${(people.error ?? teams.error)!.message}`)
    const [users, crews] = await Promise.all([
      selectIn<Row>(uniq((people.data ?? []).map((r) => r.user_id)), (ids) => db.from('users').select('id, full_name').eq('active', true).in('id', ids)),
      selectIn<Row>(uniq((teams.data ?? []).map((r) => r.team_id)), (ids) => db.from('teams').select('id, name').in('id', ids)),
    ])
    const names = [...users.map((u) => u.full_name), ...crews.map((c) => c.name)].filter(Boolean) as string[]
    if (names.length) return { name: t.name || 'assigned', people: names }
  }
  return null
}
