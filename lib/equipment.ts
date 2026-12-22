/**
 * Equipment and inventory — the pure rules (client-safe, no database). Server reads / writes: lib/equipment-db.ts and
 * lib/inventory-db.ts. Owner decisions (Nathan, 2026-12-22):
 *  - Who manages: owner / admin / operations (and super admins). A field role never manages, whatever its role slug, because
 *    the field-role deny runs before any grant (a custom role NAMED Setter / Field Tech on an operations login is still a field role).
 *  - Everyone else sees only the equipment assigned to them (field roles included). Inventory is managers only.
 *  - No money anywhere in these modules (no cost fields), so nothing here needs `reports:financials`.
 *  - Service: `service_due_on` is the next service day. "Every N days" moves it to the service day + N when service is marked done;
 *    a one-off date is cleared when done (the person sets a new one if they want).
 *  - Inventory counts are typed by people only (no automatic use); a count change needs the count the person saw (no lost update).
 * Fleet & equipment (Nathan, 2026-12-22, migration 202612220090): the same list holds vehicles, trailers, machines and tools.
 *  - Each kind shows only its own fields (`KIND_FIELDS`); blank is never shown as 0.
 *  - Nobody ever types a status: `fleetStatus` works it out (open "can't use it" problem > open problem > service due > crew or person
 *    clocked in on a job today > assigned > in the shop).
 *  - Service is due by date OR miles OR hours, whichever comes first; registration / insurance expiry count as due items too.
 *  - Money (log cost) is the one exception to "no money": only people with reports:financials enter or see it (lib/equipment-logs-db.ts).
 */
import { addDaysYmd, isYmd } from '@/lib/service-plans'
import { ymdLabel } from '@/lib/ymd-label'
import { isUuid } from '@/lib/uuid'

export const EQUIPMENT_NAME_MAX = 120
export const EQUIPMENT_KIND_MAX = 60
export const EQUIPMENT_SERIAL_MAX = 120
export const STOCK_NOTES_MAX = 1000
export const SERVICE_EVERY_MAX_DAYS = 3650
export const INVENTORY_UNIT_MAX = 20
export const COUNT_NOTE_MAX = 200
/** numeric(12, 2): the biggest count the column holds, kept well inside it. */
export const COUNT_MAX = 1_000_000_000

export { canManageStock, type StockProfile } from '@/lib/equipment-access'

export type Fail = { ok: false; status: number; error: string }
const bad = (error: string): Fail => ({ ok: false, status: 400, error })

/** Trimmed text or null; undefined = not sent. 'bad' = too long or not text. */
function optText(v: unknown, max: number): string | null | undefined | 'bad' {
  if (v === undefined) return undefined
  if (v === null) return null
  if (typeof v !== 'string') return 'bad'
  const t = v.trim()
  if (!t) return null
  return t.length > max ? 'bad' : t
}

/** A count / level: a finite number 0..COUNT_MAX with at most 2 decimals (rounded). null / '' = none; undefined = not sent. */
export function parseCount(v: unknown, opts: { positive?: boolean } = {}): number | null | undefined | 'bad' {
  if (v === undefined) return undefined
  if (v === null || v === '') return null
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.trim()) : NaN
  if (!Number.isFinite(n) || n < 0 || n > COUNT_MAX) return 'bad'
  if (opts.positive && n <= 0) return 'bad'
  return Math.round(n * 100) / 100
}

/* ---- equipment ---------------------------------------------------------------------------------------------------------- */

export type EquipmentInput = {
  name?: string
  assetKind?: AssetKind | null
  plate?: string | null
  vin?: string | null
  registrationExpiresOn?: string | null
  insuranceExpiresOn?: string | null
  odometer?: number | null
  hourMeter?: number | null
  serviceEveryMiles?: number | null
  serviceEveryHours?: number | null
  machineItemId?: string | null
  kind?: string | null
  serial?: string | null
  notes?: string | null
  serviceEveryDays?: number | null
  serviceDueOn?: string | null
  serviceAssigneeId?: string | null
}

/** Create (`requireName`) or edit fields. Only the keys sent are returned. */
export function parseEquipmentInput(raw: unknown, opts: { requireName: boolean }): { ok: true; value: EquipmentInput } | Fail {
  const b = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const out: EquipmentInput = {}
  const name = optText(b.name, EQUIPMENT_NAME_MAX)
  if (name === 'bad') return bad(`Keep the name under ${EQUIPMENT_NAME_MAX} characters`)
  if (name === null || (name === undefined && opts.requireName)) return bad('Give it a name')
  if (name !== undefined) out.name = name
  for (const [key, max, label] of [['kind', EQUIPMENT_KIND_MAX, 'type'], ['serial', EQUIPMENT_SERIAL_MAX, 'serial number'], ['notes', STOCK_NOTES_MAX, 'notes']] as const) {
    const t = optText(b[key], max)
    if (t === 'bad') return bad(`Keep the ${label} under ${max} characters`)
    if (t !== undefined) out[key] = t
  }
  if (b.serviceEveryDays !== undefined) {
    const v = b.serviceEveryDays
    if (v === null || v === '') out.serviceEveryDays = null
    else {
      const n = typeof v === 'number' ? v : Number(v)
      if (!Number.isInteger(n) || n < 1 || n > SERVICE_EVERY_MAX_DAYS) return bad('Service every: a whole number of days, 1 to 3650')
      out.serviceEveryDays = n
    }
  }
  if (b.serviceDueOn !== undefined) {
    if (b.serviceDueOn === null || b.serviceDueOn === '') out.serviceDueOn = null
    else if (!isYmd(b.serviceDueOn)) return bad('Pick a service day')
    else out.serviceDueOn = b.serviceDueOn
  }
  if (b.serviceAssigneeId !== undefined) {
    if (b.serviceAssigneeId === null || b.serviceAssigneeId === '') out.serviceAssigneeId = null
    else if (!isUuid(b.serviceAssigneeId)) return bad('Pick who gets the service task')
    else out.serviceAssigneeId = b.serviceAssigneeId
  }
  const fleet = parseFleetFields(b)
  if (!fleet.ok) return fleet
  Object.assign(out, fleet.value)
  return { ok: true, value: out }
}

/* ---- fleet: kinds and their fields -------------------------------------------------------------------------------------- */

export const ASSET_KINDS = ['vehicle', 'trailer', 'machine', 'tool'] as const
export type AssetKind = (typeof ASSET_KINDS)[number]
export const ASSET_KIND_LABELS: Record<AssetKind, string> = { vehicle: 'Vehicle', trailer: 'Trailer', machine: 'Machine', tool: 'Tool' }
export const isAssetKind = (v: unknown): v is AssetKind => typeof v === 'string' && (ASSET_KINDS as readonly string[]).includes(v)

export type FleetField = 'plate' | 'vin' | 'registrationExpiresOn' | 'insuranceExpiresOn' | 'odometer' | 'hourMeter' | 'serviceEveryMiles' | 'serviceEveryHours'
export const FLEET_FIELDS: readonly FleetField[] = ['plate', 'vin', 'registrationExpiresOn', 'insuranceExpiresOn', 'odometer', 'hourMeter', 'serviceEveryMiles', 'serviceEveryHours']

/** THE list of fields each kind has. A field not listed for the kind is never shown and is cleared when the kind is saved. */
export const KIND_FIELDS: Record<AssetKind, readonly FleetField[]> = {
  vehicle: ['plate', 'vin', 'registrationExpiresOn', 'insuranceExpiresOn', 'odometer', 'serviceEveryMiles'],
  trailer: ['plate', 'registrationExpiresOn'],
  machine: ['hourMeter', 'serviceEveryHours'],
  tool: [],
}
export const kindFields = (kind: AssetKind | null | undefined): readonly FleetField[] => (kind ? KIND_FIELDS[kind] : [])
/** Which meter a kind reads: a vehicle's miles, a machine's hours, else none. */
export const meterOf = (kind: AssetKind | null | undefined): 'miles' | 'hours' | null => (kind === 'vehicle' ? 'miles' : kind === 'machine' ? 'hours' : null)
/** Vehicles and trailers get the crew's daily "All good" check; machines and tools only take a problem report. */
export const takesDailyCheck = (kind: AssetKind | null | undefined): boolean => kind === 'vehicle' || kind === 'trailer'

export const ODOMETER_MAX = 9_999_999
export const HOURS_MAX = 99_999_999
export const EVERY_MILES_MAX = 1_000_000
export const EVERY_HOURS_MAX = 100_000

/** A meter reading: miles (whole) or hours (one decimal). null / '' = none; undefined = not sent. */
export function parseMeter(v: unknown, unit: 'miles' | 'hours'): number | null | undefined | 'bad' {
  if (v === undefined) return undefined
  if (v === null || v === '') return null
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.trim().replace(/,/g, '')) : NaN
  if (!Number.isFinite(n) || n < 0) return 'bad'
  if (unit === 'miles') return n > ODOMETER_MAX ? 'bad' : Math.round(n)
  return n > HOURS_MAX ? 'bad' : Math.round(n * 10) / 10
}

function parseFleetFields(b: Record<string, unknown>): { ok: true; value: EquipmentInput } | Fail {
  const out: EquipmentInput = {}
  if (b.assetKind !== undefined) {
    if (b.assetKind === null || b.assetKind === '') out.assetKind = null
    else if (!isAssetKind(b.assetKind)) return bad('Pick a kind: vehicle, trailer, machine or tool')
    else out.assetKind = b.assetKind
  }
  const plate = optText(b.plate, 20)
  if (plate === 'bad') return bad('Keep the plate under 20 characters')
  if (plate !== undefined) out.plate = plate ? plate.toUpperCase() : null
  const vin = optText(b.vin, 40)
  if (vin === 'bad') return bad('Keep the VIN under 40 characters')
  if (vin !== undefined) out.vin = vin ? vin.toUpperCase() : null
  for (const [key, label] of [['registrationExpiresOn', 'registration'], ['insuranceExpiresOn', 'insurance']] as const) {
    const v = b[key]
    if (v === undefined) continue
    if (v === null || v === '') out[key] = null
    else if (!isYmd(v)) return bad(`Pick the day the ${label} expires`)
    else out[key] = v
  }
  const odo = parseMeter(b.odometer, 'miles')
  if (odo === 'bad') return bad('Odometer: whole miles')
  if (odo !== undefined) out.odometer = odo
  const hrs = parseMeter(b.hourMeter, 'hours')
  if (hrs === 'bad') return bad('Hour meter: hours, 0 or more')
  if (hrs !== undefined) out.hourMeter = hrs
  for (const [key, max, label] of [['serviceEveryMiles', EVERY_MILES_MAX, 'miles'], ['serviceEveryHours', EVERY_HOURS_MAX, 'hours']] as const) {
    const v = b[key]
    if (v === undefined) continue
    if (v === null || v === '') out[key] = null
    else {
      const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''))
      if (!Number.isInteger(n) || n < 1 || n > max) return bad(`Service every: whole ${label}, 1 or more`)
      out[key] = n
    }
  }
  if (b.machineItemId !== undefined) {
    if (b.machineItemId === null || b.machineItemId === '') out.machineItemId = null
    else if (!isUuid(b.machineItemId)) return bad('Pick a machine from your list')
    else out.machineItemId = b.machineItemId
  }
  return { ok: true, value: out }
}

/** True when the input carries any fleet field (so a write needs migration 202612220090). */
export const hasFleetInput = (v: EquipmentInput): boolean => v.assetKind !== undefined || v.machineItemId !== undefined || FLEET_FIELDS.some((f) => v[f] !== undefined)

/* ---- fleet: due items (whichever first, company day) -------------------------------------------------------------------- */

/** How early an item counts as "due soon" (the KPI and the amber chip). */
export const SOON = { serviceDays: 14, papersDays: 30, miles: 500, hours: 10 } as const
/** Registration / insurance Tasks are made this many days before the expiry day. */
export const PAPERS_TASK_DAYS = 14

export type FleetFacts = {
  assetKind: AssetKind | null
  serviceDueOn: string | null
  serviceEveryMiles: number | null
  serviceEveryHours: number | null
  odometer: number | null
  hourMeter: number | null
  lastServiceOdometer: number | null
  lastServiceHours: number | null
  registrationExpiresOn: string | null
  insuranceExpiresOn: string | null
}

export type DueItem = { item: 'service' | 'registration' | 'insurance'; by: 'date' | 'miles' | 'hours'; due: boolean; soon: boolean; text: string }

const fmtInt = (n: number) => Math.round(n).toLocaleString('en-US')
const daysBetween = (a: string, b: string) => Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 86_400_000)

/** The mile / hour mark the next service is due at, or null (no interval, no reading at the last service). */
export function meterDueAt(f: FleetFacts): { by: 'miles' | 'hours'; at: number; now: number | null } | null {
  const m = meterOf(f.assetKind)
  if (m === 'miles' && f.serviceEveryMiles && f.lastServiceOdometer !== null) return { by: 'miles', at: f.lastServiceOdometer + f.serviceEveryMiles, now: f.odometer }
  if (m === 'hours' && f.serviceEveryHours && f.lastServiceHours !== null) return { by: 'hours', at: Math.round((f.lastServiceHours + f.serviceEveryHours) * 10) / 10, now: f.hourMeter }
  return null
}

/**
 * Every item with a date or mark, each due / soon / neither. Service is ONE item: due by date OR meter, whichever comes first
 * (a reached one wins; otherwise the nearer "soon" one is named). Registration / insurance only on the kinds that have them.
 */
export function dueItems(f: FleetFacts, today: string): DueItem[] {
  const out: DueItem[] = []
  const service: DueItem[] = []
  if (f.serviceDueOn) {
    const d = daysBetween(today, f.serviceDueOn)
    service.push({ item: 'service', by: 'date', due: d <= 0, soon: d > 0 && d <= SOON.serviceDays, text: d <= 0 ? `Service was due ${ymdText(f.serviceDueOn)}` : `Service due ${ymdText(f.serviceDueOn)}` })
  }
  const meter = meterDueAt(f)
  if (meter && meter.now !== null) {
    const unit = meter.by === 'miles' ? 'mi' : 'h'
    const left = meter.at - meter.now
    const soonBy = meter.by === 'miles' ? SOON.miles : SOON.hours
    service.push({ item: 'service', by: meter.by, due: left <= 0, soon: left > 0 && left <= soonBy, text: `Service at ${fmtInt(meter.at)} ${unit} (now ${fmtInt(meter.now)} ${unit})` })
  }
  const firstService = service.find((s) => s.due) ?? service.filter((s) => s.soon).sort((a, b) => Number(a.by !== 'date') - Number(b.by !== 'date'))[0] ?? service[0]
  if (firstService) out.push(firstService)
  const fields = kindFields(f.assetKind)
  for (const [item, key, label] of [['registration', 'registrationExpiresOn', 'Registration'], ['insurance', 'insuranceExpiresOn', 'Insurance']] as const) { // roofing-ok: vehicle insurance expiry, not a claim
    const day = f[key]
    if (!day || !fields.includes(key)) continue
    const d = daysBetween(today, day)
    out.push({ item, by: 'date', due: d <= 0, soon: d > 0 && d <= SOON.papersDays, text: d < 0 ? `${label} expired ${ymdText(day)}` : d === 0 ? `${label} expires today` : `${label} expires ${ymdText(day)}` })
  }
  return out
}

const ymdText = (ymd: string): string => ymdLabel(ymd)

/* ---- fleet: status (never typed; worked out) ---------------------------------------------------------------------------- */

export const FLEET_STATUSES = ['out_of_service', 'needs_attention', 'service_due', 'out_on_jobs', 'assigned', 'in_shop'] as const
export type FleetStatus = (typeof FLEET_STATUSES)[number]
export const FLEET_STATUS_META: Record<FleetStatus, { label: string; tone: 'danger' | 'warning' | 'accent' | 'info' | 'neutral' }> = {
  out_of_service: { label: 'Out of service', tone: 'danger' },
  needs_attention: { label: 'Needs attention', tone: 'warning' },
  service_due: { label: 'Service due', tone: 'warning' },
  out_on_jobs: { label: 'Out on jobs', tone: 'accent' },
  assigned: { label: 'Assigned', tone: 'info' },
  in_shop: { label: 'In the shop', tone: 'neutral' },
}

export type OpenProblem = { id: string; canUse: boolean; note: string | null; reportedBy: string | null; loggedOn: string }

export type StatusContext = {
  openProblems: readonly OpenProblem[]
  /** The assigned crew (any member) or person is clocked in on a job today. */
  clockedIn: boolean
  /** "Crew 2" / "Juan": who it is assigned to, or null for the shop. */
  assignedTo: string | null
}

function problemWhy(p: OpenProblem): string {
  const who = p.reportedBy ? `, reported by ${p.reportedBy}` : ''
  return `${p.note || 'Problem reported'}${who} ${ymdLabel(p.loggedOn, { weekday: true }).split(',')[0]}`
}

/** THE status of one piece and a one-line "why". Priority: Out of service > Needs attention > Service due > Out on jobs > Assigned / In the shop. */
export function fleetStatus(f: FleetFacts, today: string, ctx: StatusContext): { status: FleetStatus; why: string } {
  const down = ctx.openProblems.find((p) => !p.canUse)
  if (down) return { status: 'out_of_service', why: `Out of service: ${problemWhy(down)}` }
  const open = ctx.openProblems[0]
  if (open) return { status: 'needs_attention', why: `Problem: ${problemWhy(open)}` }
  const due = dueItems(f, today).find((d) => d.due)
  if (due) return { status: 'service_due', why: due.text }
  if (ctx.assignedTo && ctx.clockedIn) return { status: 'out_on_jobs', why: `Out on jobs with ${ctx.assignedTo}` }
  if (ctx.assignedTo) return { status: 'assigned', why: `With ${ctx.assignedTo}` }
  return { status: 'in_shop', why: 'In the shop' }
}

/** Due soon (the KPI): anything due now or inside its "soon" window. */
export const isDueSoon = (f: FleetFacts, today: string): boolean => dueItems(f, today).some((d) => d.due || d.soon)

/* ---- fleet: logs (no money: no cost, vendor or receipt; owner 2026-12-22) ----------------------------------------------- */

export const LOG_KINDS = ['service', 'repair', 'inspection'] as const
export type LogKind = (typeof LOG_KINDS)[number]
export const LOG_KIND_LABELS: Record<LogKind | 'problem', string> = { service: 'Service', repair: 'Repair', inspection: 'Inspection', problem: 'Problem' }
export const LOG_NOTE_MAX = 1000

export type LogInput = { kind: LogKind; loggedOn: string | null; meter: number | null; note: string | null; resolves: string[] }

/** One log from the office: what was done, the day, the miles / hours reading, a short note. `resolves` = problems a Repair closes. */
export function parseLogInput(raw: unknown, meterUnit: 'miles' | 'hours' | null): { ok: true; value: LogInput } | Fail {
  const b = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  if (typeof b.kind !== 'string' || !(LOG_KINDS as readonly string[]).includes(b.kind)) return bad('Pick what was done')
  const kind = b.kind as LogKind
  let loggedOn: string | null = null
  if (b.loggedOn !== undefined && b.loggedOn !== null && b.loggedOn !== '') {
    if (!isYmd(b.loggedOn)) return bad('Pick the day')
    loggedOn = b.loggedOn
  }
  const meter = meterUnit ? parseMeter(b.meter, meterUnit) : null
  if (meter === 'bad') return bad(meterUnit === 'miles' ? 'Odometer: whole miles' : 'Hour meter: hours, 0 or more')
  const note = optText(b.note, LOG_NOTE_MAX)
  if (note === 'bad') return bad(`Keep the note under ${LOG_NOTE_MAX} characters`)
  const resolves = Array.isArray(b.resolves) ? b.resolves.filter((x): x is string => isUuid(x)).slice(0, 20) : []
  if (kind !== 'repair' && resolves.length > 0) return bad('Only a repair closes a problem')
  return { ok: true, value: { kind, loggedOn, meter: meter ?? null, note: note ?? null, resolves } }
}

/** A problem report (crew phone or office): can it still be used, and what is wrong. */
export function parseProblemInput(raw: unknown): { ok: true; value: { canUse: boolean; note: string | null } } | Fail {
  const b = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  if (typeof b.canUse !== 'boolean') return bad('Can it still be used? Pick yes or no')
  const note = optText(b.note, LOG_NOTE_MAX)
  if (note === 'bad') return bad(`Keep the note under ${LOG_NOTE_MAX} characters`)
  return { ok: true, value: { canUse: b.canUse, note: note ?? null } }
}

/* ---- fleet: add several, swap, crew start of day ----------------------------------------------------------------------- */

export const ADD_SEVERAL_MAX = 100

/** The kind a name suggests ("Truck 3" → vehicle). An explicit kind word after a comma wins. Editable after. */
export function guessKind(text: string): AssetKind | null {
  const t = text.toLowerCase()
  for (const k of ASSET_KINDS) if (new RegExp(`\\b${k}s?\\b`).test(t)) return k
  if (/\b(truck|van|pickup|car|suv|f-?\d{3}|silverado|ram|tacoma)\b/.test(t)) return 'vehicle'
  if (/\btrailer\b/.test(t)) return 'trailer'
  if (/\b(mower|skid ?steer|washer|pressure|blower|edger|trimmer|aerator|tractor|excavator|chipper|generator|compressor|loader|bobcat)\b/.test(t)) return 'machine'
  if (/\b(ladder|saw|drill|nailer|gun|tool|harness|level)\b/.test(t)) return 'tool'
  return null
}

/** "Truck 3, vehicle" / "Mower 2" per line → names and kinds. Blank lines dropped; the same name twice kept once. */
export function parseSeveral(text: unknown): { ok: true; rows: Array<{ name: string; assetKind: AssetKind | null }> } | Fail {
  if (typeof text !== 'string') return bad('Type one per line')
  const seen = new Set<string>()
  const rows: Array<{ name: string; assetKind: AssetKind | null }> = []
  for (const line of text.split(/\r?\n/)) {
    const [rawName, rawKind] = line.split(/[,\t]/).map((x) => x?.trim() ?? '')
    if (!rawName) continue
    if (rawName.length > EQUIPMENT_NAME_MAX) return bad(`Keep each name under ${EQUIPMENT_NAME_MAX} characters`)
    const key = rawName.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    rows.push({ name: rawName, assetKind: (rawKind ? guessKind(rawKind) : null) ?? guessKind(rawName) })
  }
  if (rows.length === 0) return bad('Type one per line')
  if (rows.length > ADD_SEVERAL_MAX) return bad(`At most ${ADD_SEVERAL_MAX} at a time`)
  return { ok: true, rows }
}

type Swappable = { id: string; name: string; assetKind: AssetKind | null; status: FleetStatus; dueSoon: boolean; crewId: string | null; holderId: string | null }

/** A ready stand-in for a piece that is out of service: same kind, in the shop (unassigned), not due soon, no problem. First by name. */
export function swapCandidate<T extends Swappable>(down: Swappable, all: readonly T[]): T | null {
  if (!down.assetKind) return null
  return [...all].filter((a) => a.id !== down.id && a.assetKind === down.assetKind && !a.crewId && !a.holderId && a.status === 'in_shop' && !a.dueSoon).sort((a, b) => a.name.localeCompare(b.name))[0] ?? null
}

/** Due soon for the crew's start of day: a date within 7 days, or within 10% of the miles / hours interval. Info only. */
export function crewDueSoon(f: FleetFacts, today: string): string | null {
  if (f.serviceDueOn && daysBetween(today, f.serviceDueOn) <= 7) return daysBetween(today, f.serviceDueOn) <= 0 ? 'service due' : `service due ${ymdText(f.serviceDueOn)}`
  const m = meterDueAt(f)
  if (m && m.now !== null) {
    const every = m.by === 'miles' ? f.serviceEveryMiles ?? 0 : f.serviceEveryHours ?? 0
    const left = m.at - m.now
    if (left <= every * 0.1) return left <= 0 ? 'service due' : `service in ${fmtInt(left)} ${m.by === 'miles' ? 'mi' : 'h'}`
  }
  return null
}

/** Ask the crew for a reading only when the piece has a miles / hours interval AND the last reading is 7+ days old (or never). */
export const asksReading = (f: FleetFacts, lastReadingOn: string | null, today: string): boolean =>
  !!meterOf(f.assetKind) && !!(meterOf(f.assetKind) === 'miles' ? f.serviceEveryMiles : f.serviceEveryHours) && (!lastReadingOn || daysBetween(lastReadingOn, today) >= 7)

export type CrewGear = { id: string; name: string; assetKind: AssetKind | null; machineItemId: string | null; status: FleetStatus; why: string; dueSoon: string | null; asksReading: boolean; meter: 'miles' | 'hours' | null }

export type BeforeYouRoll = {
  /** "Truck 3 + Trailer B · Mower 2, Blower · Load: 6 items" */
  summary: string
  /** Only when something is wrong; one line each. */
  problems: Array<{ tone: 'bad' | 'warn'; text: string }>
  dueSoon: string[]
  /** The rig (vehicles / trailers) — the daily check covers these. */
  rig: CrewGear[]
  /** Everything a person may report a problem on. */
  reportable: CrewGear[]
}

/**
 * The crew lead's start-of-day card (pure). Machines the day's stops need (truck-sheet machine ids) are matched against the
 * machines assigned to the crew by their machine-list link: none assigned → "Needs a <machine>, none assigned"; every match out of
 * service → "<piece> out of service (<why>)". Nothing green is listed; the summary counts.
 */
export function beforeYouRoll(input: { gear: readonly CrewGear[]; needed: ReadonlyArray<{ itemId: string; name: string }>; loadItems: number }): BeforeYouRoll {
  const rig = input.gear.filter((g) => takesDailyCheck(g.assetKind))
  const machines = input.gear.filter((g) => g.assetKind === 'machine')
  const problems: BeforeYouRoll['problems'] = []
  const reason = (g: CrewGear) => g.why.replace(/^(Out of service|Problem): /, '').replace(/, reported by .*$/, '')
  for (const g of input.gear) {
    if (g.status === 'out_of_service') problems.push({ tone: 'bad', text: `${g.name} out of service (${reason(g)})` })
    else if (g.status === 'needs_attention') problems.push({ tone: 'warn', text: `${g.name}: ${reason(g)}` })
  }
  const using: string[] = []
  for (const n of input.needed) {
    const match = machines.filter((m) => m.machineItemId === n.itemId)
    if (match.length === 0) problems.push({ tone: 'warn', text: `Needs a ${n.name}, none assigned` })
    else {
      const ok = match.filter((m) => m.status !== 'out_of_service')
      if (ok.length > 0) using.push(ok[0].name)
      // An all-out-of-service match is already listed above.
    }
  }
  const parts = [rig.map((g) => g.name).join(' + '), using.join(', '), input.loadItems > 0 ? `Load: ${input.loadItems} item${input.loadItems === 1 ? '' : 's'}` : ''].filter(Boolean)
  return {
    summary: parts.join(' · '),
    problems,
    dueSoon: input.gear.filter((g) => g.dueSoon).map((g) => `${g.name}: ${g.dueSoon}`),
    rig,
    reportable: [...input.gear],
  }
}

/** Words on fleet Tasks: the piece's name and the item only (no customer, no cost). */
export const papersTaskBody = (item: 'registration' | 'insurance', name: string, expiresOn: string): string =>
  `${item === 'registration' ? 'Registration' : 'Insurance'} expires ${ymdText(expiresOn)}: ${name}`.slice(0, 500) // roofing-ok: vehicle insurance expiry, not a claim
export const problemTaskBody = (name: string, note: string | null, canUse: boolean): string =>
  `${canUse ? 'Problem' : 'Out of service'}: ${name}${note ? ` — ${note}` : ''}`.slice(0, 500)

/** The next service day after service was done on `servicedOn`: + every N days, or none for a one-off date. */
export function nextServiceDue(servicedOn: string, everyDays: number | null | undefined): string | null {
  return everyDays && everyDays > 0 ? addDaysYmd(servicedOn, everyDays) : null
}

/** When a schedule is set with "every N days" and no date, the first service is N days from today. */
export function firstServiceDue(today: string, everyDays: number | null | undefined, dueOn: string | null | undefined): string | null {
  if (dueOn) return dueOn
  return everyDays && everyDays > 0 ? addDaysYmd(today, everyDays) : null
}

/** Service is due (today or overdue) on the company's day. */
export const serviceIsDue = (dueOn: string | null | undefined, today: string): boolean => !!dueOn && dueOn <= today

/** The words on a service-due Task. Only the equipment's own name: no customer, address or note. */
export const serviceTaskBody = (name: string): string => `Service due: ${name}`.slice(0, 500)

/* ---- inventory ---------------------------------------------------------------------------------------------------------- */

export type InventoryInput = {
  name?: string
  unit?: string
  lowAt?: number | null
  reorderQty?: number | null
  defaultVendorId?: string | null
  notes?: string | null
  /** Create only: the starting count. A later change goes through the count writer (with history). */
  onHand?: number
}

export function parseInventoryInput(raw: unknown, opts: { create: boolean }): { ok: true; value: InventoryInput } | Fail {
  const b = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const out: InventoryInput = {}
  const name = optText(b.name, EQUIPMENT_NAME_MAX)
  if (name === 'bad') return bad(`Keep the name under ${EQUIPMENT_NAME_MAX} characters`)
  if (name === null || (name === undefined && opts.create)) return bad('Give it a name')
  if (name !== undefined) out.name = name
  const unit = optText(b.unit, INVENTORY_UNIT_MAX)
  if (unit === 'bad') return bad(`Keep the unit under ${INVENTORY_UNIT_MAX} characters`)
  if (unit === null) return bad('Say what you count it in (each, bag, box)')
  if (unit !== undefined) out.unit = unit
  else if (opts.create) out.unit = 'each'
  const low = parseCount(b.lowAt)
  if (low === 'bad') return bad('Low-stock level: a number, 0 or more')
  if (low !== undefined) out.lowAt = low
  const reorder = parseCount(b.reorderQty, { positive: true })
  if (reorder === 'bad') return bad('Order amount: a number above 0')
  if (reorder !== undefined) out.reorderQty = reorder
  if (b.defaultVendorId !== undefined) {
    if (b.defaultVendorId === null || b.defaultVendorId === '') out.defaultVendorId = null
    else if (!isUuid(b.defaultVendorId)) return bad('Pick a vendor from your list')
    else out.defaultVendorId = b.defaultVendorId
  }
  const notes = optText(b.notes, STOCK_NOTES_MAX)
  if (notes === 'bad') return bad(`Keep the notes under ${STOCK_NOTES_MAX} characters`)
  if (notes !== undefined) out.notes = notes
  if (opts.create) {
    const start = parseCount(b.onHand)
    if (start === 'bad') return bad('Count: a number, 0 or more')
    out.onHand = start ?? 0
  }
  return { ok: true, value: out }
}

/** Low stock = a level is set and the count is at or under it. */
export const isLowStock = (item: { onHand: number; lowAt: number | null }): boolean => item.lowAt !== null && item.onHand <= item.lowAt

/** How much a restock order asks for by default: the item's order amount, else back up to twice the low level (at least 1). */
export function defaultOrderQty(item: { onHand: number; lowAt: number | null; reorderQty: number | null }): number {
  if (item.reorderQty && item.reorderQty > 0) return item.reorderQty
  const want = Math.ceil((item.lowAt ?? 0) * 2 - item.onHand)
  return Math.max(1, want)
}

/** Same number? Counts arrive as numbers or numeric strings ("12.50"); compare as cents, never as text. */
export const sameCount = (a: unknown, b: unknown): boolean => {
  const x = Number(a)
  const y = Number(b)
  return Number.isFinite(x) && Number.isFinite(y) && Math.round(x * 100) === Math.round(y * 100)
}
