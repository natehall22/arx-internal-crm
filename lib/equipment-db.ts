/**
 * Equipment — the ONE server module (service client): readers, the writers (create / edit / hand out / serviced / retire), the
 * service-due Task maker and the Today count. Every write is one function with its permission check and an `ai_audit_log` row
 * (tool `equipment.*`); the screens and any future AI tool call these same functions. Rules: lib/equipment.ts.
 *
 * Before migration 202612220070 the table is missing: readers answer `{ ready: false }`, writers 503 with a plain message, the
 * cron and the Today count do nothing. Nothing here reads money.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { createHash } from 'crypto'

import {
  canManageStock,
  dueItems,
  firstServiceDue,
  FLEET_FIELDS,
  fleetStatus,
  hasFleetInput,
  isAssetKind,
  isDueSoon,
  kindFields,
  meterDueAt,
  meterOf,
  nextServiceDue,
  PAPERS_TASK_DAYS,
  papersTaskBody,
  parseEquipmentInput,
  parseSeveral,
  serviceIsDue,
  serviceTaskBody,
  takesDailyCheck,
  type AssetKind,
  type DueItem,
  type EquipmentInput,
  type Fail,
  type FleetFacts,
  type FleetField,
  type FleetStatus,
  type OpenProblem,
} from '@/lib/equipment'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { zonedInstant } from '@/lib/timezone'
import { isFieldRoleLike } from '@/lib/permissions'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { addDaysYmd, isYmd, ymdInZone } from '@/lib/service-plans'
import { isMissingColumn, isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { isUuid } from '@/lib/uuid'

export const STOCK_NOT_READY: Fail = { ok: false, status: 503, error: 'This needs a database update that has not been applied yet. Ask the office to apply it.' }
const NOT_FOUND: Fail = { ok: false, status: 404, error: 'Not found' }
const MANAGERS_ONLY: Fail = { ok: false, status: 403, error: 'Only owners and the office can change this.' }

export type StockActor = { id: string; orgId: string; manage: boolean }

type ActorProfile = { id: string; org_id: string; role?: string | null; custom_role_id?: string | null; is_super_admin?: boolean | null; active?: boolean | null }

/**
 * Who is acting and whether they manage. The field-role deny runs first: a custom role NAMED Setter / Canvasser / Field Tech is a
 * field role whatever its role slug. A failed custom-role read counts as a field role (fails closed).
 */
export async function resolveStockActor(admin: SupabaseClient, profile: ActorProfile): Promise<StockActor> {
  let fieldRole = isFieldRoleLike({ role: profile.role ?? null })
  if (!fieldRole && profile.custom_role_id) {
    const { data, error } = await admin.from('custom_roles').select('name, display_name').eq('id', profile.custom_role_id).eq('org_id', profile.org_id).maybeSingle()
    const cr = data as { name: string | null; display_name: string | null } | null
    fieldRole = error ? true : isFieldRoleLike({ role: profile.role ?? null, customRoleName: cr?.name ?? null, customRoleDisplayName: cr?.display_name ?? null })
  }
  return { id: profile.id, orgId: profile.org_id, manage: canManageStock(profile, fieldRole) }
}

export type EquipmentRow = {
  id: string
  name: string
  kind: string | null
  serial: string | null
  notes: string | null
  holderId: string | null
  holderName: string | null
  serviceEveryDays: number | null
  serviceDueOn: string | null
  lastServicedOn: string | null
  serviceAssigneeId: string | null
  serviceAssigneeName: string | null
  serviceDue: boolean
  /* Fleet (migration 202612220090; null / empty before it). */
  assetKind: AssetKind | null
  plate: string | null
  vin: string | null
  registrationExpiresOn: string | null
  insuranceExpiresOn: string | null
  odometer: number | null
  hourMeter: number | null
  serviceEveryMiles: number | null
  serviceEveryHours: number | null
  lastServiceOdometer: number | null
  lastServiceHours: number | null
  crewId: string | null
  crewName: string | null
  /** The machine list entry this machine is (truck-sheet machines: what a stop needs), or null. */
  machineItemId: string | null
  /** Worked out, never typed (lib/equipment.ts fleetStatus). */
  status: FleetStatus
  why: string
  dueSoon: boolean
  due: DueItem[]
  openProblems: OpenProblem[]
  /** The assigned crew's place on today's schedule ("Lot 12 · 8:00 AM", "Done for the day"), or null. */
  today: string | null
}

const COLUMNS = 'id, name, kind, serial, notes, holder_user_id, service_every_days, service_due_on, last_serviced_on, service_assignee_user_id, service_task_due_on, active'
const FLEET_COLUMNS = `${COLUMNS}, asset_kind, plate, vin, registration_expires_on, insurance_expires_on, odometer, hour_meter, service_every_miles, service_every_hours, last_service_odometer, last_service_hours, crew_sub_id, machine_item_id, service_task_key, registration_task_due_on, insurance_task_due_on, service_task_id`

type Raw = {
  id: string
  name: string
  kind: string | null
  serial: string | null
  notes: string | null
  holder_user_id: string | null
  service_every_days: number | null
  service_due_on: string | null
  last_serviced_on: string | null
  service_assignee_user_id: string | null
  service_task_due_on: string | null
  active: boolean
  asset_kind?: string | null
  plate?: string | null
  vin?: string | null
  registration_expires_on?: string | null
  insurance_expires_on?: string | null
  odometer?: number | null
  hour_meter?: number | string | null
  service_every_miles?: number | null
  service_every_hours?: number | null
  last_service_odometer?: number | null
  last_service_hours?: number | string | null
  crew_sub_id?: string | null
  machine_item_id?: string | null
  service_task_key?: string | null
  registration_task_due_on?: string | null
  insurance_task_due_on?: string | null
}

const num = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null)

/** A raw row's fleet facts (the pure rules read these). Missing columns (before the migration) read as blank. */
export function factsOf(r: Raw): FleetFacts {
  return {
    assetKind: isAssetKind(r.asset_kind) ? r.asset_kind : null,
    serviceDueOn: r.service_due_on ?? null,
    serviceEveryMiles: num(r.service_every_miles),
    serviceEveryHours: num(r.service_every_hours),
    odometer: num(r.odometer),
    hourMeter: num(r.hour_meter),
    lastServiceOdometer: num(r.last_service_odometer),
    lastServiceHours: num(r.last_service_hours),
    registrationExpiresOn: r.registration_expires_on ?? null,
    insuranceExpiresOn: r.insurance_expires_on ?? null,
  }
}

/** A missing fleet column (migration 202612220090 not applied yet). */
const fleetMissing = (error: { code?: string; message?: string } | null | undefined): boolean =>
  !!error && ['asset_kind', 'crew_sub_id', 'odometer', 'hour_meter', 'plate', 'vin', 'service_task_key', 'registration_expires_on', 'insurance_expires_on', 'service_every_miles', 'service_every_hours', 'last_service_odometer', 'last_service_hours', 'registration_task_due_on', 'insurance_task_due_on', 'machine_item_id'].some((c) => isMissingColumn(error, c))

export const FLEET_NOT_READY: Fail = { ok: false, status: 503, error: 'Vehicles, crews and logs turn on once a database update is applied. Ask the office to apply it. Nothing was saved.' }

async function namesFor(admin: SupabaseClient, orgId: string, ids: Array<string | null>): Promise<Map<string, string | null>> {
  const uniq = Array.from(new Set(ids.filter((x): x is string => !!x)))
  if (uniq.length === 0) return new Map()
  const { data } = await orgDb(admin, orgId).from('users').select('id, full_name').in('id', uniq)
  return new Map(((data ?? []) as Array<{ id: string; full_name: string | null }>).map((u) => [u.id, u.full_name]))
}

/** Open problems per piece (logs table; empty before the migration). Reporter = the person, else the crew. */
export async function loadOpenProblems(admin: SupabaseClient, orgId: string, ids: string[]): Promise<{ ready: boolean; byId: Map<string, OpenProblem[]> }> {
  const byId = new Map<string, OpenProblem[]>()
  if (ids.length === 0) return { ready: true, byId }
  const { data, error } = await orgDb(admin, orgId)
    .from('equipment_logs')
    .select('id, equipment_id, can_use, note, logged_on, created_by, crew_sub_id, created_at')
    .eq('kind', 'problem')
    .is('resolved_at', null)
    .in('equipment_id', ids)
    .order('created_at', { ascending: true })
    .limit(500)
  if (error) {
    if (isMissingTable(error)) return { ready: false, byId }
    throw new Error(`equipment problems: ${error.message}`)
  }
  const rows = (data ?? []) as Array<{ id: string; equipment_id: string; can_use: boolean | null; note: string | null; logged_on: string; created_by: string | null; crew_sub_id: string | null }>
  const people = await namesFor(admin, orgId, rows.map((r) => r.created_by))
  const crews = await crewNames(admin, orgId, rows.map((r) => r.crew_sub_id))
  for (const r of rows) {
    const list = byId.get(r.equipment_id) ?? []
    list.push({ id: r.id, canUse: r.can_use !== false, note: r.note, loggedOn: r.logged_on, reportedBy: (r.created_by ? people.get(r.created_by) : null) ?? (r.crew_sub_id ? crews.get(r.crew_sub_id) ?? null : null) })
    byId.set(r.equipment_id, list)
  }
  return { ready: true, byId }
}

async function crewNames(admin: SupabaseClient, orgId: string, ids: Array<string | null | undefined>): Promise<Map<string, string>> {
  const uniq = Array.from(new Set(ids.filter((x): x is string => !!x)))
  if (uniq.length === 0) return new Map()
  const { data } = await orgDb(admin, orgId).from('sub_contractors').select('id, company_name').in('id', uniq)
  return new Map(((data ?? []) as Array<{ id: string; company_name: string | null }>).map((c) => [c.id, c.company_name || 'Crew']))
}

/**
 * Who is clocked in on a job right now, started today on the company's clock (time clock, `work` entries; never GPS). A crew is
 * out when a clock runs for the crew or for any of its members. A failed read = nobody out (the status falls back to Assigned).
 */
export async function loadClockedIn(admin: SupabaseClient, orgId: string, today: string, timeZone: string, crewIds: string[], opts: { withStarts?: boolean } = {}): Promise<{ users: Set<string>; crews: Set<string>; crewStarts?: Map<string, string> }> {
  try {
    const { loadOpenClocks } = await import('@/lib/time-tracking-db')
    const open = await loadOpenClocks(admin, orgId, { kinds: ['work'], startedSince: zonedInstant(today, '00:00', timeZone).toISOString() })
    const crews = new Set(Array.from(open.subIds))
    const crewStarts = new Map(open.subStarts)
    if (crewIds.length > 0 && open.userIds.size > 0) {
      const { data } = await orgDb(admin, orgId).from('crew_members').select('sub_id, user_id').in('sub_id', crewIds)
      for (const m of (data ?? []) as Array<{ sub_id: string; user_id: string }>) {
        if (!open.userIds.has(m.user_id)) continue
        crews.add(m.sub_id)
        const at = open.userStarts.get(m.user_id)
        const cur = crewStarts.get(m.sub_id)
        if (at && (!cur || Date.parse(at) < Date.parse(cur))) crewStarts.set(m.sub_id, at)
      }
    }
    return { users: open.userIds, crews, ...(opts.withStarts ? { crewStarts } : {}) }
  } catch (e) {
    console.error('[equipment] clock read failed', e instanceof Error ? e.message : e)
    return { users: new Set(), crews: new Set(), ...(opts.withStarts ? { crewStarts: new Map<string, string>() } : {}) }
  }
}

/** Each crew's place on today's schedule, from the ONE today's-work reader (lib/today-crews.ts). A failed read = nothing shown. */
async function loadCrewPlaces(admin: SupabaseClient, orgId: string, crewIds: string[], now: Date): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (crewIds.length === 0) return out
  try {
    const [{ loadTodaysCrews }, { isOrgFeatureOn }] = await Promise.all([import('@/lib/today-crews'), import('@/lib/org-features-server')])
    const servicePlans = await isOrgFeatureOn(orgId, 'servicePlans').catch(() => false)
    const { all } = await loadTodaysCrews(admin, orgId, { servicePlans }, now, { uncapped: true })
    for (const id of crewIds) {
      const mine = all.filter((r) => r.subId === id)
      if (mine.length === 0) continue
      const next = mine.find((r) => r.pill !== 'done')
      out.set(id, next ? [next.where, next.time].filter(Boolean).join(' · ') : 'Done for the day')
    }
  } catch (e) {
    console.error('[equipment] schedule read failed', e instanceof Error ? e.message : e)
  }
  return out
}

type ListCtx = { today: string; names: Map<string, string | null>; crews: Map<string, string>; problems: Map<string, OpenProblem[]>; clock: { users: Set<string>; crews: Set<string> }; places: Map<string, string> }

function toRow(r: Raw, c: ListCtx): EquipmentRow {
  const f = factsOf(r)
  const crewId = r.crew_sub_id ?? null
  const crewName = crewId ? c.crews.get(crewId) ?? 'Crew' : null
  const holderName = r.holder_user_id ? c.names.get(r.holder_user_id) ?? 'Someone' : null
  const openProblems = c.problems.get(r.id) ?? []
  const clockedIn = crewId ? c.clock.crews.has(crewId) : r.holder_user_id ? c.clock.users.has(r.holder_user_id) : false
  const { status, why } = fleetStatus(f, c.today, { openProblems, clockedIn, assignedTo: crewName ?? holderName })
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    serial: r.serial,
    notes: r.notes,
    holderId: r.holder_user_id,
    holderName,
    serviceEveryDays: r.service_every_days,
    lastServicedOn: r.last_serviced_on,
    serviceAssigneeId: r.service_assignee_user_id,
    serviceAssigneeName: r.service_assignee_user_id ? c.names.get(r.service_assignee_user_id) ?? null : null,
    serviceDue: serviceIsDue(r.service_due_on, c.today),
    ...f,
    plate: r.plate ?? null,
    vin: r.vin ?? null,
    crewId,
    crewName,
    machineItemId: r.machine_item_id ?? null,
    status,
    why,
    dueSoon: isDueSoon(f, c.today),
    due: dueItems(f, c.today),
    openProblems,
    today: crewId && takesDailyCheck(f.assetKind) ? c.places.get(crewId) ?? null : null,
  }
}

/** Read active rows with the fleet columns, falling back to the old columns before the migration. */
async function readRows(admin: SupabaseClient, orgId: string, build: (cols: string, fleet: boolean) => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>): Promise<{ rows: Raw[]; fleet: boolean } | { missing: true }> {
  let res = await build(FLEET_COLUMNS, true)
  let fleet = true
  if (res.error && fleetMissing(res.error)) {
    fleet = false
    res = await build(COLUMNS, false)
  }
  if (res.error) {
    if (isMissingTable(res.error)) return { missing: true }
    throw new Error(`equipment list: ${res.error.message}`)
  }
  return { rows: (res.data ?? []) as Raw[], fleet }
}

export type EquipmentList = { ready: true; fleet: boolean; logs: boolean; rows: EquipmentRow[]; today: string } | { ready: false }

/**
 * The list this person may see: managers every active piece; everyone else (field roles included) only what is assigned to them
 * or to a crew they are on. Field roles never see the service assignee (an internal office detail). Nothing here carries money.
 */
export async function listEquipment(admin: SupabaseClient, actor: StockActor, now = new Date(), opts: { places?: boolean } = {}): Promise<EquipmentList> {
  const timeZone = await loadOrgTimeZone(admin, actor.orgId)
  const today = ymdInZone(now, timeZone)
  let myCrews: string[] = []
  if (!actor.manage) {
    // Fails closed: an unreadable crew list = only what is handed to the person.
    const { loadCrewSubIds } = await import('@/lib/time-tracking-db')
    myCrews = await loadCrewSubIds(admin, actor.orgId, actor.id).then((c) => c.all, () => [])
  }
  const read = await readRows(admin, actor.orgId, (cols, fleet) => {
    let q = orgDb(admin, actor.orgId).from('equipment').select(cols).eq('active', true).order('name', { ascending: true }).limit(500)
    if (!actor.manage) q = fleet && myCrews.length > 0 ? q.or(`holder_user_id.eq.${actor.id},crew_sub_id.in.(${myCrews.join(',')})`) : q.eq('holder_user_id', actor.id)
    return q
  })
  if ('missing' in read) return { ready: false }
  const raws = read.rows
  const crewIds = Array.from(new Set(raws.map((r) => r.crew_sub_id).filter((x): x is string => !!x)))
  const [names, crews, problems, clock, places] = await Promise.all([
    namesFor(admin, actor.orgId, raws.flatMap((r) => [r.holder_user_id, actor.manage ? r.service_assignee_user_id : null])),
    crewNames(admin, actor.orgId, crewIds),
    read.fleet ? loadOpenProblems(admin, actor.orgId, raws.map((r) => r.id)) : Promise.resolve({ ready: false, byId: new Map<string, OpenProblem[]>() }),
    read.fleet ? loadClockedIn(admin, actor.orgId, today, timeZone, crewIds) : Promise.resolve({ users: new Set<string>(), crews: new Set<string>() }),
    read.fleet && opts.places !== false ? loadCrewPlaces(admin, actor.orgId, crewIds, now) : Promise.resolve(new Map<string, string>()),
  ])
  const rows = raws.map((r) => toRow(r, { today, names, crews, problems: problems.byId, clock, places }))
  return { ready: true, fleet: read.fleet, logs: read.fleet && problems.ready, today, rows: actor.manage ? rows : rows.map((r) => ({ ...r, serviceAssigneeId: null, serviceAssigneeName: null })) }
}

/** People who can hold equipment or get a service task: active members of this company. */
export async function listStockPeople(admin: SupabaseClient, orgId: string): Promise<Array<{ id: string; name: string }>> {
  const { data } = await orgDb(admin, orgId).from('users').select('id, full_name').eq('active', true).order('full_name', { ascending: true }).limit(500)
  return ((data ?? []) as Array<{ id: string; full_name: string | null }>).map((u) => ({ id: u.id, name: u.full_name || 'Unnamed' }))
}

/** The company's crews (the ONE crew list the schedule and crew links use, lib/org-crew-list.ts). */
export async function listStockCrews(admin: SupabaseClient, orgId: string): Promise<Array<{ id: string; name: string }>> {
  const { loadSubCrews } = await import('@/lib/org-crew-list')
  return (await loadSubCrews(admin, orgId).catch(() => [])).map((c) => ({ id: c.id, name: c.name }))
}

async function audit(admin: SupabaseClient, actor: StockActor, tool: string, ids: string[], detail: string) {
  const { writeAudit } = await import('@/lib/ai-connector/audit')
  // After the change is saved: a failed log line warns and the change stands (lessons: side effects after a commit warn and continue).
  await writeAudit(admin, { orgId: actor.orgId, userId: actor.id, clientId: null, tool, recordIds: ids, result: 'ok', detail }).catch((e) =>
    console.error('[equipment] audit row not written', { tool, error: e instanceof Error ? e.message : e })
  )
}

async function checkPerson(admin: SupabaseClient, orgId: string, id: string | null | undefined): Promise<boolean> {
  if (!id) return true
  const { activeMember } = await import('@/lib/reminders')
  return activeMember(admin, orgId, id)
}

async function checkCrew(admin: SupabaseClient, orgId: string, id: string | null | undefined): Promise<boolean> {
  if (!id) return true
  const { data } = await orgDb(admin, orgId).from('sub_contractors').select('id').eq('id', id).eq('active', true).maybeSingle()
  return !!data
}

/** The machine list entry (truck-sheet machines: hour-billed price-book items, lib/truck-sheet.ts isMachineItem) must be this company's machine. */
async function checkMachineItem(admin: SupabaseClient, orgId: string, id: string | null | undefined): Promise<boolean> {
  if (!id) return true
  const { machinesRefusal } = await import('@/lib/truck-sheet-db')
  return (await machinesRefusal(admin, orgId, [id])) === null
}

async function loadOne(admin: SupabaseClient, orgId: string, id: string): Promise<{ row: Raw | null; fleet: boolean } | Fail> {
  if (!isUuid(id)) return NOT_FOUND
  try {
    const read = await readRows(admin, orgId, (cols) => orgDb(admin, orgId).from('equipment').select(cols).eq('id', id).limit(1))
    if ('missing' in read) return STOCK_NOT_READY
    return { row: read.rows[0] ?? null, fleet: read.fleet }
  } catch {
    return { ok: false, status: 500, error: 'Could not read that equipment' }
  }
}

const FLEET_COL: Record<FleetField, string> = {
  plate: 'plate',
  vin: 'vin',
  registrationExpiresOn: 'registration_expires_on',
  insuranceExpiresOn: 'insurance_expires_on',
  odometer: 'odometer',
  hourMeter: 'hour_meter',
  serviceEveryMiles: 'service_every_miles',
  serviceEveryHours: 'service_every_hours',
}

/** Database columns for the fields sent. Saving a kind clears the fields that kind does not have (they are never shown). */
function columnsFor(v: EquipmentInput, stored?: Raw | null): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (v.name !== undefined) out.name = v.name
  if (v.kind !== undefined) out.kind = v.kind
  if (v.serial !== undefined) out.serial = v.serial
  if (v.notes !== undefined) out.notes = v.notes
  if (v.serviceEveryDays !== undefined) out.service_every_days = v.serviceEveryDays
  if (v.serviceDueOn !== undefined) out.service_due_on = v.serviceDueOn
  if (v.serviceAssigneeId !== undefined) out.service_assignee_user_id = v.serviceAssigneeId
  if (!hasFleetInput(v)) return out
  if (v.assetKind !== undefined) out.asset_kind = v.assetKind
  if (v.machineItemId !== undefined) out.machine_item_id = v.machineItemId
  for (const f of FLEET_FIELDS) if (v[f] !== undefined) out[FLEET_COL[f]] = v[f]
  const kind = v.assetKind !== undefined ? v.assetKind : isAssetKind(stored?.asset_kind) ? (stored!.asset_kind as AssetKind) : null
  if (v.assetKind !== undefined) {
    for (const f of FLEET_FIELDS) if (!kindFields(kind).includes(f)) out[FLEET_COL[f]] = null
    if (kind !== 'machine') out.machine_item_id = null
  }
  // A new miles / hours interval starts counting from today's reading.
  const odo = out.odometer !== undefined ? (out.odometer as number | null) : num(stored?.odometer)
  const hrs = out.hour_meter !== undefined ? (out.hour_meter as number | null) : num(stored?.hour_meter)
  if (out.service_every_miles && num(stored?.last_service_odometer) === null && odo !== null) out.last_service_odometer = odo
  if (out.service_every_hours && num(stored?.last_service_hours) === null && hrs !== null) out.last_service_hours = hrs
  return out
}

/** holderId / crewId from a body: a person OR a crew OR neither (the shop). A bare value = a person id (the old shape). */
function parseTarget(raw: unknown): { holderId: string | null; crewId: string | null } | Fail {
  const b = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : { holderId: raw }
  const pick = (v: unknown) => (v === undefined || v === null || v === '' ? null : v)
  const holderId = pick(b.holderId)
  const crewId = pick(b.crewId)
  if ((holderId !== null && !isUuid(holderId)) || (crewId !== null && !isUuid(crewId))) return { ok: false, status: 400, error: 'Pick someone from your company, a crew, or the shop' }
  if (holderId && crewId) return { ok: false, status: 400, error: 'Pick a crew or a person, not both' }
  return { holderId: holderId as string | null, crewId: crewId as string | null }
}

export async function createEquipment(admin: SupabaseClient, actor: StockActor, raw: unknown, now = new Date()): Promise<{ ok: true; id: string } | Fail> {
  if (!actor.manage) return MANAGERS_ONLY
  const parsed = parseEquipmentInput(raw, { requireName: true })
  if (!parsed.ok) return parsed
  const v = parsed.value
  const target = parseTarget(raw)
  if ('ok' in target) return target
  if (!(await checkPerson(admin, actor.orgId, target.holderId)) || !(await checkPerson(admin, actor.orgId, v.serviceAssigneeId))) return { ok: false, status: 400, error: 'Pick someone from your company' }
  if (!(await checkCrew(admin, actor.orgId, target.crewId))) return { ok: false, status: 400, error: 'Pick a crew from your list' }
  if (!(await checkMachineItem(admin, actor.orgId, v.machineItemId))) return { ok: false, status: 400, error: 'Pick a machine from your list' }
  const today = await orgTodayYmd(admin, actor.orgId, now)
  const due = firstServiceDue(today, v.serviceEveryDays, v.serviceDueOn)
  const row: Record<string, unknown> = {
    ...columnsFor(v),
    holder_user_id: target.holderId,
    service_due_on: due,
    // A schedule needs someone to tell: the person who set it up (owner / office) unless they picked someone.
    service_assignee_user_id: due ? v.serviceAssigneeId ?? actor.id : v.serviceAssigneeId ?? null,
    created_by: actor.id,
    active: true,
  }
  if (target.crewId) row.crew_sub_id = target.crewId
  const { data, error } = await orgDb(admin, actor.orgId).from('equipment').insert(row).select('id').single()
  if (error || !data) {
    if (isMissingTable(error)) return STOCK_NOT_READY
    if (fleetMissing(error)) return FLEET_NOT_READY
    console.error('[equipment] create failed', error?.message)
    return { ok: false, status: 500, error: 'Could not save the equipment' }
  }
  const id = (data as { id: string }).id
  await audit(admin, actor, 'equipment.create', [id], 'Equipment added')
  return { ok: true, id }
}

/**
 * "Add several" (office, day one): one per line, kind guessed from the words, editable after. One create per row (each audited);
 * idempotent on name: a name already in the active list (any case) is skipped, so a double tap or a pasted list run twice adds nothing.
 */
export async function createSeveralEquipment(admin: SupabaseClient, actor: StockActor, text: unknown, now = new Date()): Promise<{ ok: true; added: number; skipped: string[] } | Fail> {
  if (!actor.manage) return MANAGERS_ONLY
  const parsed = parseSeveral(text)
  if (!parsed.ok) return parsed
  const read = await readRows(admin, actor.orgId, (cols) => orgDb(admin, actor.orgId).from('equipment').select(cols).eq('active', true).limit(1000))
  if ('missing' in read) return STOCK_NOT_READY
  const have = new Set(read.rows.map((r) => r.name.trim().toLowerCase()))
  const skipped: string[] = []
  let added = 0
  for (const row of parsed.rows) {
    if (have.has(row.name.toLowerCase())) {
      skipped.push(row.name)
      continue
    }
    const made = await createEquipment(admin, actor, read.fleet && row.assetKind ? { name: row.name, assetKind: row.assetKind } : { name: row.name }, now)
    if (!made.ok) return added > 0 ? { ok: true, added, skipped } : made
    have.add(row.name.toLowerCase())
    added++
  }
  return { ok: true, added, skipped }
}

export async function updateEquipment(admin: SupabaseClient, actor: StockActor, id: string, raw: unknown, now = new Date()): Promise<{ ok: true } | Fail> {
  if (!actor.manage) return MANAGERS_ONLY
  const parsed = parseEquipmentInput(raw, { requireName: false })
  if (!parsed.ok) return parsed
  const one = await loadOne(admin, actor.orgId, id)
  if ('ok' in one) return one
  if (!one.row || !one.row.active) return NOT_FOUND
  const v = parsed.value
  if (hasFleetInput(v) && !one.fleet) return FLEET_NOT_READY
  if (!(await checkPerson(admin, actor.orgId, v.serviceAssigneeId))) return { ok: false, status: 400, error: 'Pick someone from your company' }
  if (!(await checkMachineItem(admin, actor.orgId, v.machineItemId))) return { ok: false, status: 400, error: 'Pick a machine from your list' }
  const cols = columnsFor(v, one.row)
  // "Every N days" set with no date and none stored: the first service is N days from today.
  if (v.serviceEveryDays && v.serviceDueOn === undefined && !one.row.service_due_on) cols.service_due_on = firstServiceDue(await orgTodayYmd(admin, actor.orgId, now), v.serviceEveryDays, null)
  const willHaveDue = cols.service_due_on !== undefined ? cols.service_due_on : one.row.service_due_on
  // A schedule always has someone to tell: "Me" (empty) = the person saving it.
  if (willHaveDue && (cols.service_assignee_user_id === null || (cols.service_assignee_user_id === undefined && !one.row.service_assignee_user_id))) cols.service_assignee_user_id = actor.id
  if (Object.keys(cols).length === 0) return { ok: false, status: 400, error: 'Nothing to change' }
  const { error } = await orgDb(admin, actor.orgId).from('equipment').update({ ...cols, updated_at: now.toISOString() }).eq('id', id)
  if (error) return isMissingTable(error) ? STOCK_NOT_READY : fleetMissing(error) ? FLEET_NOT_READY : { ok: false, status: 500, error: 'Could not save the change' }
  await audit(admin, actor, 'equipment.update', [id], `Changed: ${Object.keys(cols).join(', ')}`)
  return { ok: true }
}

/**
 * Hand a piece to a person, a crew (the company's crews) or back to the shop. `target` = a person id / null (the shop), or
 * `{ holderId?, crewId? }`. A person and a crew never both: setting one clears the other.
 */
export async function assignEquipment(admin: SupabaseClient, actor: StockActor, id: string, target: unknown, now = new Date()): Promise<{ ok: true } | Fail> {
  if (!actor.manage) return MANAGERS_ONLY
  const t = parseTarget(target)
  if ('ok' in t) return t
  const one = await loadOne(admin, actor.orgId, id)
  if ('ok' in one) return one
  if (!one.row || !one.row.active) return NOT_FOUND
  if (t.crewId && !one.fleet) return FLEET_NOT_READY
  if (!(await checkPerson(admin, actor.orgId, t.holderId))) return { ok: false, status: 400, error: 'Pick someone from your company, or the shop' }
  if (!(await checkCrew(admin, actor.orgId, t.crewId))) return { ok: false, status: 400, error: 'Pick a crew from your list' }
  const cols: Record<string, unknown> = { holder_user_id: t.holderId, updated_at: now.toISOString() }
  if (one.fleet) cols.crew_sub_id = t.crewId
  const { error } = await orgDb(admin, actor.orgId).from('equipment').update(cols).eq('id', id)
  if (error) return isMissingTable(error) ? STOCK_NOT_READY : { ok: false, status: 500, error: 'Could not save the change' }
  const ids = [id, ...(t.holderId ? [t.holderId] : []), ...(t.crewId ? [t.crewId] : [])]
  await audit(admin, actor, 'equipment.assign', ids, t.crewId ? 'Handed to a crew' : t.holderId ? 'Handed to a person' : 'Back in the shop')
  return { ok: true }
}

export const ASSIGN_MANY_MAX = 50

/**
 * Assign several at once ("Assign to crew…" on the Fleet page): the same writer per piece (each audited). Returns what each piece
 * had before, so one Undo puts them all back through the same writer.
 */
export async function assignManyEquipment(admin: SupabaseClient, actor: StockActor, ids: unknown, target: unknown, now = new Date()): Promise<{ ok: true; done: number; before: Array<{ id: string; holderId: string | null; crewId: string | null }>; failed: Array<{ id: string; error: string }> } | Fail> {
  if (!actor.manage) return MANAGERS_ONLY
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > ASSIGN_MANY_MAX || !ids.every(isUuid)) return { ok: false, status: 400, error: `Pick 1 to ${ASSIGN_MANY_MAX} pieces` }
  const list = Array.from(new Set(ids as string[]))
  const read = await readRows(admin, actor.orgId, (cols) => orgDb(admin, actor.orgId).from('equipment').select(cols).in('id', list).eq('active', true))
  if ('missing' in read) return STOCK_NOT_READY
  const before = new Map(read.rows.map((r) => [r.id, { id: r.id, holderId: r.holder_user_id, crewId: r.crew_sub_id ?? null }]))
  const failed: Array<{ id: string; error: string }> = []
  const done: Array<{ id: string; holderId: string | null; crewId: string | null }> = []
  for (const id of list) {
    const was = before.get(id)
    if (!was) {
      failed.push({ id, error: 'Not found' })
      continue
    }
    // Undo sends each piece's own target; a plain call sends the one target for all.
    const per = target && typeof target === 'object' && !Array.isArray(target) && (target as Record<string, unknown>)[id] !== undefined ? (target as Record<string, unknown>)[id] : target
    const r = await assignEquipment(admin, actor, id, per, now)
    if (r.ok) done.push(was)
    else failed.push({ id, error: r.error })
  }
  return { ok: true, done: done.length, before: done, failed }
}

/**
 * Service done on `servicedOn` (default today, never in the future). Every N days → the next due day moves on; a one-off date clears.
 * Conditional on the due day the person saw, so a double tap or two people tapping moves it once. `meter` (the odometer / hour meter
 * at the service) restarts the miles / hours count; without one the stored reading is used.
 */
export async function markEquipmentServiced(admin: SupabaseClient, actor: StockActor, id: string, servicedOn: unknown, now = new Date(), opts: { meter?: number | null } = {}): Promise<{ ok: true; nextDue: string | null } | Fail> {
  if (!actor.manage) return MANAGERS_ONLY
  const today = await orgTodayYmd(admin, actor.orgId, now)
  const day = servicedOn === undefined || servicedOn === null || servicedOn === '' ? today : servicedOn
  if (!isYmd(day)) return { ok: false, status: 400, error: 'Pick the day it was serviced' }
  if (day > today) return { ok: false, status: 400, error: 'Pick today or an earlier day' }
  const one = await loadOne(admin, actor.orgId, id)
  if ('ok' in one) return one
  if (!one.row || !one.row.active) return NOT_FOUND
  const nextDue = nextServiceDue(day, one.row.service_every_days)
  const cols: Record<string, unknown> = { last_serviced_on: day, service_due_on: nextDue, updated_at: now.toISOString() }
  if (one.fleet) {
    const m = meterOf(factsOf(one.row).assetKind)
    const stored = num(m === 'miles' ? one.row.odometer : one.row.hour_meter)
    const reading = opts.meter ?? stored
    if (m === 'miles' && reading !== null) cols.last_service_odometer = Math.round(reading)
    if (m === 'hours' && reading !== null) cols.last_service_hours = reading
    if (m && opts.meter != null && opts.meter > (stored ?? -1)) cols[m === 'miles' ? 'odometer' : 'hour_meter'] = m === 'miles' ? Math.round(opts.meter) : opts.meter
  }
  let q = orgDb(admin, actor.orgId).from('equipment').update(cols).eq('id', id)
  q = one.row.service_due_on ? q.eq('service_due_on', one.row.service_due_on) : q.is('service_due_on', null)
  const { data, error } = await q.select('id')
  if (error) return isMissingTable(error) ? STOCK_NOT_READY : { ok: false, status: 500, error: 'Could not save the change' }
  if (!data || (data as unknown[]).length === 0) return { ok: false, status: 409, error: 'Someone changed this a moment ago. Look again.' }
  await audit(admin, actor, 'equipment.serviced', [id], `Serviced ${day}${nextDue ? `, next ${nextDue}` : ''}`)
  return { ok: true, nextDue }
}

/** A newer meter reading (from a log): only ever moves the odometer / hour meter up. Before the migration: nothing. */
export async function raiseMeter(admin: SupabaseClient, orgId: string, id: string, kind: AssetKind | null, reading: number | null): Promise<void> {
  const m = meterOf(kind)
  if (!m || reading === null) return
  const col = m === 'miles' ? 'odometer' : 'hour_meter'
  const value = m === 'miles' ? Math.round(reading) : reading
  const db = orgDb(admin, orgId)
  await db.from('equipment').update({ [col]: value }).eq('id', id).is(col, null)
  await db.from('equipment').update({ [col]: value }).eq('id', id).lt(col, value)
}

/** Retire (never deleted): it leaves every list and stops making service tasks. */
export async function retireEquipment(admin: SupabaseClient, actor: StockActor, id: string, now = new Date()): Promise<{ ok: true } | Fail> {
  if (!actor.manage) return MANAGERS_ONLY
  const one = await loadOne(admin, actor.orgId, id)
  if ('ok' in one) return one
  if (!one.row || !one.row.active) return NOT_FOUND
  const { error } = await orgDb(admin, actor.orgId).from('equipment').update({ active: false, updated_at: now.toISOString() }).eq('id', id)
  if (error) return { ok: false, status: 500, error: 'Could not save the change' }
  await audit(admin, actor, 'equipment.retire', [id], 'Retired')
  return { ok: true }
}

/**
 * Today's "Needs you": pieces that are Out of service, Need attention or have Service due (dates, miles, hours, registration,
 * insurance). Before the fleet migration: service due by date only, as before. null = could not be read (or not applied yet).
 */
export async function countEquipmentServiceDue(admin: SupabaseClient, orgId: string, today: string): Promise<{ count: number; down: number } | null> {
  try {
    const read = await readRows(admin, orgId, (cols) => orgDb(admin, orgId).from('equipment').select(cols).eq('active', true).limit(1000))
    if ('missing' in read) return null
    if (!read.fleet) return { count: read.rows.filter((r) => serviceIsDue(r.service_due_on, today)).length, down: 0 }
    const problems = await loadOpenProblems(admin, orgId, read.rows.map((r) => r.id))
    const needs = read.rows.filter((r) => (problems.byId.get(r.id)?.length ?? 0) > 0 || dueItems(factsOf(r), today).some((d) => d.due))
    return { count: needs.length, down: needs.filter((r) => problems.byId.get(r.id)?.some((p) => !p.canUse)).length }
  } catch {
    return null
  }
}

/** The Task id for one piece's one due day: the same inputs always give the same id, so a second insert can never make a second Task. */
export function serviceTaskId(orgId: string, equipmentId: string, dueOn: string): string {
  return uuidFrom(`equipment-service:${orgId}:${equipmentId}:${dueOn}`)
}

/** A stable id for any other fleet row or Task (registration / insurance / meter service / a problem / a daily check). */
export function fleetTaskId(orgId: string, equipmentId: string, item: string, key: string): string {
  return uuidFrom(`equipment-${item}:${orgId}:${equipmentId}:${key}`)
}

function uuidFrom(text: string): string {
  const h = createHash('sha256').update(text).digest('hex')
  // Shaped as a v4-style UUID (version and variant bits set) so it is a valid uuid for the column.
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${h.slice(18, 20)}-${h.slice(20, 32)}`
}

/** Fleet settings (owners, Settings → Jobs & plans → Fleet): who gets fleet Tasks when a piece has no service person. */
export const FLEET_SETTINGS_KEY = 'fleet'
export function readFleetSettings(stored: unknown): { taskUserId: string | null } {
  const o = stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Record<string, unknown>) : {}
  return { taskUserId: isUuid(o.taskUserId) ? (o.taskUserId as string) : null }
}
export async function loadFleetSettings(admin: SupabaseClient, orgId: string): Promise<{ taskUserId: string | null }> {
  const { data } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
  const settings = ((data as { settings?: Record<string, unknown> | null } | null)?.settings ?? {}) as Record<string, unknown>
  return readFleetSettings(settings[FLEET_SETTINGS_KEY])
}

type TaskPerson = { id: string; full_name: string | null; role: string }

/**
 * Who gets a fleet Task: the piece's own service person while active, else the person picked in Settings (Fleet), else the
 * company's first active owner / admin.
 */
export async function fleetTaskPerson(admin: SupabaseClient, orgId: string, chosen: string | null): Promise<TaskPerson | null> {
  const db = orgDb(admin, orgId)
  const setting = await loadFleetSettings(admin, orgId).catch(() => ({ taskUserId: null }))
  for (const uid of [chosen, setting.taskUserId]) {
    if (!uid) continue
    const { data } = await db.from('users').select('id, full_name, role').eq('id', uid).eq('active', true).maybeSingle()
    if (data) return data as TaskPerson
  }
  const { data } = await db.from('users').select('id, full_name, role').eq('active', true).in('role', ['owner', 'admin']).order('created_at', { ascending: true }).limit(1)
  return ((data ?? []) as TaskPerson[])[0] ?? null
}

/** Make a fleet Task (createReminder), set by and for that person, with a derived id. 'exists' = already there (never a second). */
export async function makeFleetTask(admin: SupabaseClient, orgId: string, person: { id: string; full_name: string | null }, task: { id: string; dueOn: string; body: string }, now: Date, opts: { bellFrom?: string } = {}): Promise<'made' | 'exists' | 'failed'> {
  const db = orgDb(admin, orgId)
  const { data: before } = await db.from('reminders').select('id').eq('id', task.id).maybeSingle()
  if (before) return 'exists'
  const { createReminder } = await import('@/lib/reminders')
  // No record attached (it opens Today), only the piece's name; set by and for the person (no extra bell).
  const viewer = { userId: person.id, orgId, ownerLike: false, jobBoard: false, jobEdit: false, jobFinancials: false, managerLike: false, closerLike: false } as never
  const made = await createReminder(admin, orgId, { id: person.id, name: person.full_name, viewer, mayPrivate: false }, { assigneeId: person.id, dueOn: task.dueOn, body: task.body }, now, { id: task.id })
  if (made.ok) {
    // A problem rings at once (the morning's due bell has already gone); service / papers Tasks ring with the due bell.
    if (opts.bellFrom) {
      const { ringAssignedBell } = await import('@/lib/reminders')
      await ringAssignedBell(admin, orgId, made.reminder, opts.bellFrom, now).catch((e) => console.error('[equipment] bell failed', e))
    }
    return 'made'
  }
  const { data: existing } = await db.from('reminders').select('id').eq('id', task.id).maybeSingle()
  if (existing) return 'exists'
  console.error('[equipment] task not made', { orgId, taskId: task.id, error: made.error })
  return 'failed'
}

export type ServiceTaskSummary = { made: number; skipped: number }

/** One Task to make for a piece: the claim column, the value it claims, the value it had (for release), the Task. */
export type TaskItem = { claim: 'service_task_due_on' | 'service_task_key' | 'registration_task_due_on' | 'insurance_task_due_on'; value: string; prev: string | null; taskId: string; dueOn: string; body: string; setTaskId: boolean }

/**
 * The Tasks a piece needs today (pure). Service is ONE item per service cycle: due by date OR miles OR hours, whichever first — a
 * date that is due claims `service_task_due_on` (the original claim, same Task id as before the fleet update); a meter that is due
 * claims `service_task_key` = "<last service day>|miles:<mark>". Once either made this cycle's Task, the other does not.
 * Registration / insurance: a Task from PAPERS_TASK_DAYS before the expiry day, one per expiry day.
 */
export function fleetTaskItems(orgId: string, r: Raw, today: string): TaskItem[] {
  const out: TaskItem[] = []
  const f = factsOf(r)
  const cycle = `${r.last_serviced_on ?? ''}|`
  const meterKeyDone = typeof r.service_task_key === 'string' && r.service_task_key.startsWith(cycle)
  const dateDue = serviceIsDue(r.service_due_on, today)
  const dateTaskDone = !!r.service_due_on && r.service_task_due_on === r.service_due_on
  if (dateDue && r.service_due_on && !dateTaskDone && !meterKeyDone) {
    out.push({ claim: 'service_task_due_on', value: r.service_due_on, prev: r.service_task_due_on, taskId: serviceTaskId(orgId, r.id, r.service_due_on), dueOn: r.service_due_on < today ? today : r.service_due_on, body: serviceTaskBody(r.name), setTaskId: true })
  } else if (!dateTaskDone && !meterKeyDone) {
    const m = meterDueAt(f)
    if (m && m.now !== null && m.now >= m.at) {
      const key = `${cycle}${m.by}:${m.at}`
      out.push({ claim: 'service_task_key', value: key, prev: r.service_task_key ?? null, taskId: fleetTaskId(orgId, r.id, 'service', key), dueOn: today, body: serviceTaskBody(r.name), setTaskId: false })
    }
  }
  const fields = kindFields(f.assetKind)
  const soonLine = addDaysYmd(today, PAPERS_TASK_DAYS)
  for (const [item, key, claim] of [['registration', 'registrationExpiresOn', 'registration_task_due_on'], ['insurance', 'insuranceExpiresOn', 'insurance_task_due_on']] as const) {
    const day = f[key]
    if (!day || !fields.includes(key) || day > soonLine) continue
    const prev = (r[claim] ?? null) as string | null
    if (prev === day) continue
    out.push({ claim, value: day, prev, taskId: fleetTaskId(orgId, r.id, item, day), dueOn: today, body: papersTaskBody(item, r.name, day), setTaskId: false })
  }
  return out
}

/**
 * Service, registration and insurance that have come due become ONE Task each (the existing reminders system, `createReminder`)
 * for the piece's service person (else the Settings fleet person, else the first owner / admin). Idempotent, run every morning
 * (and safe to re-run): the piece is CLAIMED for that item and due day first (conditional update), and the Task id is derived
 * from (company, piece, item, due day), so a re-run, a second server or a lost race never makes a second Task. A failed Task
 * releases the claim so the next run tries again. The Task is due today when the day has passed (Tasks cannot be set in the past).
 */
export async function ensureEquipmentServiceTasks(admin: SupabaseClient, orgId: string, now = new Date()): Promise<ServiceTaskSummary> {
  const summary: ServiceTaskSummary = { made: 0, skipped: 0 }
  const db = orgDb(admin, orgId)
  const today = await orgTodayYmd(admin, orgId, now)
  const read = await readRows(admin, orgId, (cols, fleet) => {
    const q = db.from('equipment').select(cols).eq('active', true).limit(1000)
    return fleet ? q : q.lte('service_due_on', today)
  })
  if ('missing' in read) return summary
  for (const p of read.rows) {
    const items = fleetTaskItems(orgId, p, today)
    if (items.length === 0) continue
    const person = await fleetTaskPerson(admin, orgId, p.service_assignee_user_id)
    if (!person) {
      summary.skipped += items.length
      continue
    }
    for (const it of items) {
      // The claim: only one run gets the row back for this item and due day.
      let claim = db.from('equipment').update({ [it.claim]: it.value }).eq('id', p.id)
      if (it.claim === 'service_task_due_on') claim = claim.eq('service_due_on', it.value)
      claim = it.prev ? claim.eq(it.claim, it.prev) : claim.is(it.claim, null)
      const { data: claimed, error: claimErr } = await claim.select('id')
      if (claimErr || !claimed || (claimed as unknown[]).length === 0) {
        summary.skipped++
        continue
      }
      const result = await makeFleetTask(admin, orgId, person, { id: it.taskId, dueOn: it.dueOn, body: it.body }, now)
      if (result !== 'failed') {
        if (result === 'made') summary.made++
        else summary.skipped++
        if (it.setTaskId) await db.from('equipment').update({ service_task_id: it.taskId }).eq('id', p.id).eq('service_task_due_on', it.value)
        continue
      }
      // Release the claim so the next run tries again (only if it is still ours).
      await db.from('equipment').update({ [it.claim]: it.prev }).eq('id', p.id).eq(it.claim, it.value)
      summary.skipped++
    }
  }
  return summary
}
