/**
 * Builds supabase/data-fixes/2026-12-17_precision_sample_data.sql: realistic SAMPLE data for the real Precision Maintenance
 * company (owner demo, Thu 2026-12-17). Pure and deterministic: every id is a name-based UUID, every date is worked out from
 * TODAY in the company's time zone, and visit days come from the app's own rules (lib/service-plans.ts planVisitDates), so the
 * nightly generator agrees with the rows we insert.
 *
 * Run:  npx tsx scripts/precision-samples/build.ts
 * The SQL file it writes holds the whole dataset as one literal plus the preview / dry_run / apply / undo functions.
 */
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fromZonedTime } from 'date-fns-tz'
import { DEFAULT_TIMEZONE } from '@/lib/timezone'
import { planVisitDates, addDaysYmd, weekdayOfYmd, type Season } from '@/lib/service-plans'
import type { IncludedService } from '@/lib/service-packages'

// ---------------------------------------------------------------------------------------------------------------------
// Fixed facts (read from prod 2026-12-16, read-only)
// ---------------------------------------------------------------------------------------------------------------------
const ORG = '9e824301-03b7-4776-98bf-1709a505acdb'
const TZ = DEFAULT_TIMEZONE // the SQL preview refuses to run unless orgs.timezone equals this
const TODAY = '2026-12-17'
const HORIZON = '2027-01-10' // visits we insert ourselves; the app's generator tops up the rest of its 42-day window
const EVAN = 'f2fb1f64-655f-4d7e-8e9e-838c0b6c9027' // real owner (admin, super admin)
const DR_HORTON = '861521ef-2005-46fc-89c0-5e41c6fafe56' // real builder customer (created by the owner 2026-12-15)
const WESLEY: Record<string, { id: string; addr: string }> = {
  '190': { id: 'd22ccc60-81ef-4490-b8e0-1cd3233ac9b8', addr: '4 Argonne Drive, Crawfordville, FL 32327' },
  '263': { id: '87086515-ece8-4c69-84da-e78b73c0ccfc', addr: '172 Dellwood Road, Crawfordville, FL 32327' },
  '264': { id: 'fe6ca8db-cf75-4f9d-816d-616f4163b645', addr: '176 Dellwood Road, Crawfordville, FL 32327' },
  '265': { id: '5561de61-e85a-484a-a2c9-c1ab7c832bc0', addr: '180 Dellwood Road, Crawfordville, FL 32327' },
  '266': { id: '8b120475-445a-4b46-a2e3-b557027bcd1d', addr: '184 Dellwood Road, Crawfordville, FL 32327' },
  '291': { id: 'e5ed6f43-4149-4ab0-a68a-4c44d4e982ce', addr: '185 Dellwood Road, Crawfordville, FL 32327' },
  '298': { id: 'd90add17-fa15-4f3c-a513-0b232a3689fa', addr: '157 Dellwood Road, Crawfordville, FL 32327' },
}
const PRICEBOOK = '82fc5f59-019d-42c1-b268-b5e4a6861232' // "Default Pricebook"
const PB = {
  softWash: { id: '74da7981-ebfd-494d-a8a3-aa220121c43e', name: 'Soft wash', unit: 'home' },
  stdPlants: { id: 'b09d80bd-e6d5-4e0e-82df-ef1532300646', name: 'Standard plant package', unit: 'package', price: 550 },
  smallPlants: { id: '6ffbd8ba-940b-4701-802a-aaf5e1ca559b', name: 'Small plant package', unit: 'package', price: 425 },
  sod: { id: '036c839f-eb0c-44ca-aa73-eab21461cc5c', name: 'Sod installation', unit: 'pallet', price: 220 },
  mowing: { id: 'ceb641ec-79eb-4dce-ac3c-f4fb36b68d1f', name: 'Standard yard mowing', unit: 'lot', price: 45 },
  roughGrade: { id: '4ed2dc9b-7ac5-4c7d-8203-f7304fdee7f2', name: 'Tractor service · Rough grade', unit: 'hour', price: 250 },
  finalGrade: { id: '73b714a1-3f8a-45d4-99a9-dc17a1827985', name: 'Tractor service · Final grade', unit: 'hour', price: 300 },
  haul: { id: '6b592430-1be1-4a54-a9b8-d80d8eb7a4ef', name: 'Tractor service · Haul outs', unit: 'load', price: 50 },
  fill: { id: '790c37c6-c7ad-4f99-8fb4-f2286a267955', name: 'Tractor service · Grading fill', unit: 'load', price: 50 },
  extClean: { id: 'dc246751-348c-47ff-8627-282e0e016a5f', name: 'Exterior cleaning', unit: 'hour', price: 75 },
} as const
const TPL_BRONZE = '169b592a-12c9-4e03-8984-7dd27e70cf5c'
const TPL_GOLD = 'dc33c1a7-e7f8-4487-8e2a-cf4c60b96b28'

// REAL company setup (owner decision 2026-12-17): NOT sample data, NOT in the manifest, never removed by undo.
// Made by release_backups.precision_real_setup() on apply (insert-if-missing by these fixed ids).
const realId = (key: string) => {
  const x = createHash('md5').update(`precision-real-2026-12-17:${key}`).digest('hex')
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`
}
const TPL_SILVER = realId('tpl:silver')
const SILVER_PRICE = 249 // placeholder between Bronze $169 and Gold $329 - Evan to confirm
type RealItem = { id: string; name: string; unit: string; trade: string; labor: boolean; desc: string }
const REAL_ITEMS: Record<string, RealItem> = {
  moveOut: { id: realId('item:move_out_cleaning'), name: 'Move-out interior cleaning', unit: 'sqft', trade: 'Construction cleaning', labor: false, desc: 'Kitchen, baths, floors, baseboards, inside cabinets and appliances. Set your price per sq ft.' },
  sprinklerRepair: { id: realId('item:sprinkler_repair'), name: 'Sprinkler repair (per zone)', unit: 'each', trade: 'Landscaping', labor: false, desc: 'Repair broken heads and lines in one irrigation zone. Set your price.' },
  sprinklerHead: { id: realId('item:sprinkler_head'), name: 'Sprinkler head replacement', unit: 'each', trade: 'Landscaping', labor: false, desc: 'Rotor / spray head, installed and adjusted. Set your price.' },
  irrigationInspect: { id: realId('item:irrigation_inspection'), name: 'Irrigation system inspection', unit: 'visit', trade: 'Landscaping', labor: false, desc: 'Run every zone, check coverage, controller schedule and rain sensor. Set your price.' },
  backflow: { id: realId('item:backflow_test'), name: 'Backflow test (annual)', unit: 'each', trade: 'Landscaping', labor: false, desc: 'Backflow preventer test with report. Set your price.' },
  mulch: { id: realId('item:mulch'), name: 'Mulch install', unit: 'yard', trade: 'Landscaping', labor: false, desc: 'Mulch per cubic yard, beds edged first. Set your price.' },
  palm: { id: realId('item:palm_trimming'), name: 'Palm trimming', unit: 'each', trade: 'Landscaping', labor: false, desc: 'Per palm: dead fronds and seed pods removed. Set your price.' },
  hedge: { id: realId('item:hedge_trimming'), name: 'Hedge trimming', unit: 'hour', trade: 'Landscaping', labor: true, desc: 'Shape hedges and shrubs, haul clippings. Set your hourly price.' },
}

// ---------------------------------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------------------------------
/** Same as SQL release_backups.ps_id(key): md5(prefix || key)::uuid. */
const KEY_OF = new Map<string, string>()
function uid(key: string): string {
  const x = createHash('md5').update(`precision-sample-2026-12-17:${key}`).digest('hex')
  KEY_OF.set(`${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`, key)
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`
}
/** Company-local wall clock -> UTC ISO (DST-safe through date-fns-tz). */
function at(ymd: string, hm = '09:00'): string {
  return fromZonedTime(`${ymd}T${hm}:00`, TZ).toISOString()
}
let seed = 20261217
function rnd(): number {
  seed = (seed * 1103515245 + 12345) % 2147483648
  return seed / 2147483648
}
const pick = <T,>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)]
const between = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1))
const money = (n: number) => Math.round(n * 100) / 100
const cents = (n: number) => Math.round(n * 100)
const hm = (h: number, m = 0) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
const ymdOf = (iso: string) => iso.slice(0, 10)
const firstOfMonth = (ymd: string) => `${ymd.slice(0, 7)}-01`
function nextMonthFirst(ymd: string): string {
  const y = Number(ymd.slice(0, 4))
  const m = Number(ymd.slice(5, 7))
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`
}

// Every row goes through add(); the order of first appearance of a table is the insert order (parents first).
type Row = Record<string, unknown>
const tables = new Map<string, Row[]>()
function add(table: string, row: Row): Row {
  if (!tables.has(table)) tables.set(table, [])
  tables.get(table)!.push(row)
  return row
}
const SAMPLE_NOTE = 'Sample data (demo) - removed before real data starts'
// The recipe: the calls the SQL expanders replay (expand.sql). TS rows above are only for the plan summary and the asserts.
const calls: Array<[string, Row]> = []
// Compact on the way out: a sample uuid becomes 'k:<key>' (the SQL rebuilds it with ps_id), an exact-minute UTC instant drops ':00.000'.
const compact = (_k: string, v: unknown) => {
  if (v === undefined) return null
  if (typeof v !== 'string') return v
  const key = KEY_OF.get(v)
  if (key) return `k:${key}`
  return /^\d{4}-\d\d-\d\dT\d\d:\d\d:00\.000Z$/.test(v) ? `${v.slice(0, 16)}Z` : v
}
const call = (kind: string, a: Row) => { calls.push([kind, JSON.parse(JSON.stringify(a, compact))]) }
const K = (key: string) => `k:${key}`
const LD: unknown[][] = []
const LDI = new Map<string, number>()
function lineCode(l: { name: string; desc?: string; unit: string; price: number; item?: { id: string }; optKey?: string; optName?: string }): number {
  const e = [l.name, l.desc ?? null, l.unit, l.price, l.item?.id ?? null, l.optKey ?? null, l.optName ?? null]
  const key = JSON.stringify(e)
  if (!LDI.has(key)) { LDI.set(key, LD.length); LD.push(e) }
  return LDI.get(key)!
}
const trim = (a: unknown[]) => { while (a.length && (a[a.length - 1] === null || a[a.length - 1] === undefined)) a.pop(); return a }

// ---------------------------------------------------------------------------------------------------------------------
// People: sample users (no login) and crews
// ---------------------------------------------------------------------------------------------------------------------
type Person = { key: string; id: string; name: string; role: string; phone: string; dash: 'sales' | 'ops' }
let phoneSeq = 100
const nextPhone = () => {
  if (phoneSeq > 199) return null
  const p = `(850) 555-0${phoneSeq}`
  phoneSeq += 1
  return p
}
const people: Person[] = [
  { key: 'dana', name: 'Dana Whitfield', role: 'operations', dash: 'ops' },
  { key: 'marcus', name: 'Marcus Bell', role: 'sales_rep', dash: 'sales' },
  { key: 'kayla', name: 'Kayla Simmons', role: 'sales_rep', dash: 'sales' },
  { key: 'jordan', name: 'Jordan Price', role: 'sales_rep', dash: 'sales' },
  { key: 'carlos', name: 'Carlos Rivera', role: 'field_tech', dash: 'ops' },
  { key: 'tyler', name: 'Tyler Johnson', role: 'field_tech', dash: 'ops' },
].map((p) => ({ ...p, id: uid(`user:${p.key}`), phone: nextPhone()! })) as Person[]
const P = Object.fromEntries(people.map((p) => [p.key, p])) as Record<string, Person>
const created0 = at('2026-01-05', '08:00')

for (const p of people) {
  const email = `${p.name.toLowerCase().replace(/[^a-z]+/g, '.')}.sample@example.com`
  // auth row: no password, no confirmed email, banned until 2999 -> cannot sign in by password, magic link or reset.
  add('auth.users', {
    instance_id: '00000000-0000-0000-0000-000000000000',
    id: p.id,
    aud: 'authenticated',
    role: 'authenticated',
    email,
    encrypted_password: null,
    email_confirmed_at: null,
    banned_until: '2999-01-01T00:00:00Z',
    raw_app_meta_data: { provider: 'email', providers: ['email'], sample: true },
    raw_user_meta_data: { full_name: p.name, sample: true },
    is_sso_user: false,
    is_anonymous: false,
    created_at: created0,
    updated_at: created0,
  })
}
for (const p of people) call('user', { k: p.key, name: p.name, role: p.role, phone: p.phone, dash: p.dash, email: `${p.name.toLowerCase().replace(/[^a-z]+/g, '.')}.sample@example.com` })
for (const p of people) {
  add('users', {
    id: p.id,
    org_id: ORG,
    role: p.role,
    full_name: p.name,
    phone: p.phone,
    email: null, // no address -> never a recipient of sale / payment / morning emails
    active: true,
    is_test_account: false, // shows on the scoreboard; pay is blocked by settled-externally jobs + no pay plan + no clock rows
    show_in_reports: true,
    dashboard_view: p.dash,
    ui_prefs: { sample: true },
    created_at: created0,
  })
}

const CREW_MOW = uid('crew:mow')
const CREW_WASH = uid('crew:wash')
add('sub_contractors', { id: CREW_MOW, org_id: ORG, company_name: 'Mow Crew 1', contact_name: 'Carlos Rivera', phone: P.carlos.phone, email: null, scheduling_email: null, services: ['Lawn care', 'Landscaping', 'Tractor / land work'], active: true, tracks_time: true, internal_notes: SAMPLE_NOTE, created_at: created0 })
add('sub_contractors', { id: CREW_WASH, org_id: ORG, company_name: 'Wash & Clean Crew', contact_name: 'Tyler Johnson', phone: P.tyler.phone, email: null, scheduling_email: null, services: ['Soft wash / pressure washing', 'Construction cleaning', 'Clean-up'], active: true, tracks_time: true, internal_notes: SAMPLE_NOTE, created_at: created0 })
call('crew', { k: 'mow', name: 'Mow Crew 1', contact: 'Carlos Rivera', phone: P.carlos.phone, services: ['Lawn care', 'Landscaping', 'Tractor / land work'] })
call('crew', { k: 'wash', name: 'Wash & Clean Crew', contact: 'Tyler Johnson', phone: P.tyler.phone, services: ['Soft wash / pressure washing', 'Construction cleaning', 'Clean-up'] })
call('crewm', { crew: 'mow', user: 'carlos', lead: true })
call('crewm', { crew: 'mow', user: 'tyler', lead: false })
call('crewm', { crew: 'wash', user: 'tyler', lead: true })
add('crew_members', { id: uid('cm:mow:carlos'), org_id: ORG, sub_id: CREW_MOW, user_id: P.carlos.id, is_lead: true, created_by: P.dana.id, created_at: created0 })
add('crew_members', { id: uid('cm:mow:tyler'), org_id: ORG, sub_id: CREW_MOW, user_id: P.tyler.id, is_lead: false, created_by: P.dana.id, created_at: created0 })
add('crew_members', { id: uid('cm:wash:tyler'), org_id: ORG, sub_id: CREW_WASH, user_id: P.tyler.id, is_lead: true, created_by: P.dana.id, created_at: created0 })

// ---------------------------------------------------------------------------------------------------------------------
// Property custom fields (definitions are sample too; undo keeps one only if a non-sample record uses it)
// ---------------------------------------------------------------------------------------------------------------------
const CF = {
  sprinkler: uid('cf:sprinkler'),
  zones: uid('cf:zones'),
  controller: uid('cf:controller'),
  gate: uid('cf:gate'),
  dogs: uid('cf:dogs'),
  hoa: uid('cf:hoa'),
}
const cfDefs: Array<[string, string, string, number]> = [
  [CF.sprinkler, 'Sprinkler system', 'yes_no', 10],
  [CF.zones, 'Sprinkler zones', 'number', 20],
  [CF.controller, 'Irrigation controller location', 'text', 30],
  [CF.gate, 'Gate code', 'text', 40],
  [CF.dogs, 'Dogs on property', 'yes_no', 50],
  [CF.hoa, 'HOA rules', 'text', 60],
]
for (const [id, label, type, sort] of cfDefs) {
  call('cfdef', { k: Object.entries(CF).find(([, v]) => v === id)![0], label, type, sort })
  add('custom_field_definitions', { id, org_id: ORG, entity: 'property', label, field_type: type, options: [], required: false, visible_to_field: true, sort, active: true, created_by: P.dana.id, updated_by: P.dana.id, created_at: created0 })
}

// ---------------------------------------------------------------------------------------------------------------------
// Plain plan templates (the company has only Bronze / Gold packages): Weekly mowing (Florida seasons) + Bi-weekly mowing
// ---------------------------------------------------------------------------------------------------------------------
const FL_SEASONS: Season[] = [
  { from: '03-01', to: '10-31', frequency: 'weekly' },
  { from: '11-01', to: '02-28', frequency: 'every_2_weeks' },
]
const YEAR_WEEKLY: Season[] = [{ from: '01-01', to: '12-31', frequency: 'weekly' }]
const YEAR_BIWEEKLY: Season[] = [{ from: '01-01', to: '12-31', frequency: 'every_2_weeks' }]
const TPL_WEEKLY = uid('tpl:weekly')
const TPL_BIWEEKLY = uid('tpl:biweekly')
const MOW_LINES = ['Mow', 'Edge', 'Trim', 'Blow']
call('tpl', { k: 'weekly', name: 'Weekly mowing', desc: 'Weekly Mar-Oct, every 2 weeks Nov-Feb (Florida growing season).', seasons: FL_SEASONS, lines: MOW_LINES })
call('tpl', { k: 'biweekly', name: 'Bi-weekly mowing', desc: 'Every 2 weeks all year.', seasons: YEAR_BIWEEKLY, lines: MOW_LINES })
add('service_plan_templates', { id: TPL_WEEKLY, org_id: ORG, name: 'Weekly mowing', trade: 'lawn_care', description: 'Weekly Mar-Oct, every 2 weeks Nov-Feb (Florida growing season).', seasons: FL_SEASONS, billing_basis: 'per_visit', taxable: false, pricing: { tiers: [], fields: [], allowCustom: true }, steps: [], active: true, version: 1, created_by: P.dana.id, updated_by: P.dana.id, service_lines: MOW_LINES, included_services: [], created_at: created0 })
add('service_plan_templates', { id: TPL_BIWEEKLY, org_id: ORG, name: 'Bi-weekly mowing', trade: 'lawn_care', description: 'Every 2 weeks all year.', seasons: YEAR_BIWEEKLY, billing_basis: 'per_visit', taxable: false, pricing: { tiers: [], fields: [], allowCustom: true }, steps: [], active: true, version: 1, created_by: P.dana.id, updated_by: P.dana.id, service_lines: MOW_LINES, included_services: [], created_at: created0 })

const GOLD_SERVICES: IncludedService[] = [
  { key: 'mowing_edging_trimming_blowing', name: 'Mowing, edging, trimming & blowing', months: [3, 4, 5, 6, 7, 8, 9, 10, 11], item_id: null, per_year: 36 },
  { key: 'leaf_removal', name: 'Leaf removal', months: [1, 2, 11, 12], item_id: null, per_year: 6 },
  { key: 'winter_property_cleanup', name: 'Winter property cleanup', months: [1, 2, 12], item_id: null, per_year: 3 },
  { key: 'gutter_cleaning', name: 'Gutter cleaning', months: [1, 2, 11, 12], item_id: null, per_year: 3 },
  { key: 'extended_pressure_washing', name: 'Extended pressure washing', months: [1, 2], item_id: null, per_year: 2 },
  { key: 'light_shrub_trimming', name: 'Light shrub trimming', months: [3, 4, 5, 9, 10, 11], item_id: null, per_year: 6 },
  { key: 'bed_maintenance', name: 'Bed maintenance', months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], item_id: null, per_year: 12 },
  { key: 'mulch_pine_straw_refresh', name: 'Mulch / pine straw refresh', months: [3, 9], item_id: null, per_year: 2 },
]
const SILVER_SERVICES: IncludedService[] = [
  { key: 'mowing_edging_trimming_blowing', name: 'Mowing, edging, trimming & blowing', months: [3, 4, 5, 6, 7, 8, 9, 10, 11], item_id: null, per_year: 34 },
  { key: 'leaf_removal', name: 'Leaf removal', months: [1, 2, 11, 12], item_id: null, per_year: 5 },
  { key: 'winter_property_cleanup', name: 'Winter property cleanup', months: [1, 2, 12], item_id: null, per_year: 2 },
  { key: 'gutter_cleaning', name: 'Gutter cleaning', months: [1, 2, 11, 12], item_id: null, per_year: 2 },
  { key: 'extended_pressure_washing', name: 'Extended pressure washing', months: [1, 2], item_id: null, per_year: 1 },
  { key: 'light_shrub_trimming', name: 'Light shrub trimming', months: [3, 4, 5, 9, 10, 11], item_id: null, per_year: 5 },
  { key: 'bed_maintenance', name: 'Bed maintenance', months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], item_id: null, per_year: 12 },
  { key: 'mulch_pine_straw_refresh', name: 'Mulch / pine straw refresh', months: [3], item_id: null, per_year: 1 },
]
const BRONZE_SERVICES: IncludedService[] = [
  { key: 'mowing_edging_trimming_blowing', name: 'Mowing, edging, trimming & blowing', months: [3, 4, 5, 6, 7, 8, 9, 10, 11], item_id: null, per_year: 32 },
  { key: 'leaf_removal', name: 'Leaf removal', months: [1, 2, 11, 12], item_id: null, per_year: 4 },
  { key: 'winter_property_cleanup', name: 'Winter property cleanup', months: [1, 2, 12], item_id: null, per_year: 2 },
  { key: 'gutter_cleaning', name: 'Gutter cleaning', months: [1, 2, 11, 12], item_id: null, per_year: 2 },
  { key: 'extended_pressure_washing', name: 'Extended pressure washing', months: [1, 2], item_id: null, per_year: 1 },
  { key: 'light_shrub_trimming', name: 'Light shrub trimming', months: [3, 4, 5, 9, 10, 11], item_id: null, per_year: 4 },
  { key: 'bed_maintenance', name: 'Bed maintenance', months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], item_id: null, per_year: 12 },
]

// ---------------------------------------------------------------------------------------------------------------------
// Customers + properties
// ---------------------------------------------------------------------------------------------------------------------
const STREETS = ['Heron Bay Dr', 'Sawgrass Ln', 'Palmetto Trace', 'Live Oak Bend', 'Cypress Hollow Rd', 'Pelican Point Ct', 'Marsh Wren Way', 'Tupelo Ridge Rd', 'Saddle Creek Dr', 'Osprey Landing', 'Longleaf Pine Cir', 'Wiregrass Ct', 'Blue Heron Run', 'Sandhill Crane Dr', 'Magnolia Shade Ln', 'Turkey Oak Trl']
const CITIES = [
  { city: 'Crawfordville', zip: '32327', lat: 30.176, lng: -84.375 },
  { city: 'Tallahassee', zip: '32312', lat: 30.52, lng: -84.25 },
  { city: 'Tallahassee', zip: '32311', lat: 30.41, lng: -84.2 },
  { city: 'Medart', zip: '32327', lat: 30.1, lng: -84.39 },
]
type Cust = { key: string; id: string; name: string; email: string | null; phone: string | null; addr: string; propId: string; lat: number; lng: number; category: string }
const custs = new Map<string, Cust>()
function customer(key: string, name: string, category: 'residential' | 'commercial' | 'new_build', opts: { created?: string; fields?: Row; street?: string; withPhone?: boolean } = {}): Cust {
  const existing = custs.get(key)
  if (existing) return existing
  const c = pick(CITIES)
  const street = opts.street ?? `${between(12, 4980)} ${pick(STREETS)}`
  const addr = `${street}, ${c.city}, FL ${c.zip}`
  const lat = Number((c.lat + (rnd() - 0.5) * 0.08).toFixed(6))
  const lng = Number((c.lng + (rnd() - 0.5) * 0.08).toFixed(6))
  const local = name.toLowerCase().replace(/&/g, 'and').replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, '')
  const id = uid(`cust:${key}`)
  const propId = uid(`prop:${key}`)
  const phone = opts.withPhone === false ? null : nextPhone()
  const created = opts.created ?? at('2026-01-06', '10:00')
  call('cust', { k: key, name, cat: category, phone, email: `${local}@example.com`, addr, street, city: c.city, zip: c.zip, lat, lng, created, fields: opts.fields ?? {} })
  add('customers', { id, org_id: ORG, name, phone, email: `${local}@example.com`, address_text: addr, category, custom_fields: { sample: true }, messages_off_at: created, sync_status: 'skipped', created_at: created })
  add('properties', { id: propId, org_id: ORG, customer_id: id, address_text: addr, address_line1: street, city: c.city, state: 'FL', zip: c.zip, lat, lng, source: 'manual', active: true, custom_fields: { sample: true, ...(opts.fields ?? {}) }, created_by: P.dana.id, created_at: created })
  const cu: Cust = { key, id, name, email: `${local}@example.com`, phone, addr, propId, lat, lng, category }
  custs.set(key, cu)
  return cu
}
function lotProperty(builder: Cust, dev: string, lot: string, street: string, created: string): { id: string; addr: string } {
  const addr = `${street}, Crawfordville, FL 32327`
  const id = uid(`lot:${dev}:${lot}`)
  call('lotprop', { b: builder.id === DR_HORTON ? DR_HORTON : K(`cust:${builder.key}`), dev, lot, street, created })
  add('properties', { id, org_id: ORG, customer_id: builder.id, address_text: addr, address_line1: street, city: 'Crawfordville', state: 'FL', zip: '32327', lot, community: dev, source: 'manual', active: true, custom_fields: { sample: true }, created_by: P.dana.id, created_at: created })
  return { id, addr }
}
/** Property custom-field values, keyed by the field's short name (the SQL maps each to its definition id). */
const yard = (sprinkler: boolean, zones: number | null, gate: string | null, dogs: boolean, controller: string | null, hoa: string | null): Row => {
  const f: Row = { sprinkler, dogs }
  if (zones != null) f.zones = zones
  if (gate) f.gate = gate
  if (controller) f.controller = controller
  if (hoa) f.hoa = hoa
  return f
}

// ---------------------------------------------------------------------------------------------------------------------
// Sales records: lead -> opportunity -> proposal (+lines) -> contract -> project -> job
// ---------------------------------------------------------------------------------------------------------------------
type Line = { name: string; desc?: string; unit: string; qty: number; price: number; item?: { id: string }; optKey?: string; optName?: string; sqft?: number; tpl?: string; planStart?: string; planWeekday?: number }
const L = {
  // Sample quote prices on lines tied to the real items (the items themselves carry no price until Evan sets one)
  sprinklerRepair: (zones: number): Line => ({ name: REAL_ITEMS.sprinklerRepair.name, desc: `Repair broken heads and lines, ${zones} zone${zones === 1 ? '' : 's'}`, unit: 'each', qty: zones, price: 85, item: REAL_ITEMS.sprinklerRepair }),
  sprinklerHeads: (n: number): Line => ({ name: REAL_ITEMS.sprinklerHead.name, desc: 'Rain Bird 5004 rotor / spray head, installed and adjusted', unit: 'each', qty: n, price: 28, item: REAL_ITEMS.sprinklerHead }),
  irrigationInspect: (): Line => ({ name: REAL_ITEMS.irrigationInspect.name, desc: 'Run every zone, check coverage, controller schedule and rain sensor', unit: 'visit', qty: 1, price: 95, item: REAL_ITEMS.irrigationInspect }),
  backflow: (): Line => ({ name: REAL_ITEMS.backflow.name, desc: 'Certified backflow preventer test with report', unit: 'each', qty: 1, price: 75, item: REAL_ITEMS.backflow }),
  mulch: (yd: number): Line => ({ name: REAL_ITEMS.mulch.name, desc: 'Brown hardwood mulch, beds edged first', unit: 'yard', qty: yd, price: 68, item: REAL_ITEMS.mulch }),
  pineStraw: (b: number): Line => ({ name: 'Pine straw install', unit: 'bale', qty: b, price: 7.5 }),
  hedge: (h: number): Line => ({ name: REAL_ITEMS.hedge.name, desc: 'Shape hedges and shrubs, haul clippings', unit: 'hour', qty: h, price: 65, item: REAL_ITEMS.hedge }),
  palm: (n: number): Line => ({ name: REAL_ITEMS.palm.name, desc: 'Remove dead fronds and seed pods', unit: 'each', qty: n, price: 45, item: REAL_ITEMS.palm }),
  aeration: (): Line => ({ name: 'Core aeration', desc: 'Core aeration, full lawn', unit: 'visit', qty: 1, price: 145 }),
  overseed: (): Line => ({ name: 'Overseed (rye) after aeration', unit: 'visit', qty: 1, price: 120 }),
  leafCleanup: (h: number): Line => ({ name: 'Leaf cleanup', desc: 'Blow and haul leaves from lawn and beds', unit: 'hour', qty: h, price: 60 }),
  pressureDriveway: (): Line => ({ name: 'Pressure washing - driveway and walks', unit: 'job', qty: 1, price: 185 }),
  pressureCommercial: (sqft: number, rate: number): Line => ({ name: 'Pressure washing - sidewalks, curbs and entries', desc: `${sqft.toLocaleString('en-US')} sq ft at $${rate.toFixed(2)}/sq ft`, unit: 'sqft', qty: sqft, price: rate }),
  softWashLarge: (): Line => ({ name: 'Soft wash (Larger home)', desc: 'Rate depends on home square footage.', unit: 'home', qty: 1, price: 400, item: PB.softWash, optKey: 'o2', optName: 'Larger home' }),
  softWashSmall: (): Line => ({ name: 'Soft wash (Smaller home)', desc: 'Rate depends on home square footage.', unit: 'home', qty: 1, price: 225, item: PB.softWash, optKey: 'o1', optName: 'Smaller home' }),
  roofSoftWash: (): Line => ({ name: 'Siding and soffit soft wash', desc: 'Low-pressure wash of siding, soffits and gutters faces', unit: 'job', qty: 1, price: 325 }),
  extClean: (h: number): Line => ({ name: PB.extClean.name, unit: 'hour', qty: h, price: PB.extClean.price, item: PB.extClean }),
  sod: (pallets: number): Line => ({ name: PB.sod.name, unit: 'pallet', qty: pallets, price: PB.sod.price, item: PB.sod }),
  rough: (h: number): Line => ({ name: PB.roughGrade.name, unit: 'hour', qty: h, price: PB.roughGrade.price, item: PB.roughGrade }),
  final: (h: number): Line => ({ name: PB.finalGrade.name, unit: 'hour', qty: h, price: PB.finalGrade.price, item: PB.finalGrade }),
  haul: (n: number): Line => ({ name: PB.haul.name, unit: 'load', qty: n, price: PB.haul.price, item: PB.haul }),
  fill: (n: number): Line => ({ name: PB.fill.name, unit: 'load', qty: n, price: PB.fill.price, item: PB.fill }),
  stdPlants: (n = 1): Line => ({ name: PB.stdPlants.name, unit: 'package', qty: n, price: PB.stdPlants.price, item: PB.stdPlants }),
  smallPlants: (n = 1): Line => ({ name: PB.smallPlants.name, unit: 'package', qty: n, price: PB.smallPlants.price, item: PB.smallPlants }),
  pavers: (sqft: number): Line => ({ name: 'Paver patio install', desc: `${sqft} sq ft, compacted base, polymeric sand`, unit: 'sqft', qty: sqft, price: 18.5 }),
  retainingWall: (ft: number): Line => ({ name: 'Retaining wall (block)', unit: 'lin ft', qty: ft, price: 42 }),
  moveOut: (sqft: number): Line => ({ name: REAL_ITEMS.moveOut.name, desc: `Kitchen, baths, floors, baseboards, inside cabinets and appliances - ${sqft.toLocaleString('en-US')} sq ft`, unit: 'sqft', qty: sqft, price: 0.22, item: REAL_ITEMS.moveOut }),
  windowsInterior: (): Line => ({ name: 'Interior window and track cleaning', unit: 'job', qty: 1, price: 120 }),
  constructionClean: (kind: 'Rough clean' | 'Final clean' | 'Touch-up clean', sqft: number): Line => ({ name: `Construction cleaning - ${kind}`, desc: `${sqft.toLocaleString('en-US')} sq ft`, unit: 'sqft', qty: sqft, price: kind === 'Rough clean' ? 0.18 : kind === 'Final clean' ? 0.3 : 0.08 }),
}
const lineTotal = (l: Line) => (l.tpl ? 0 : money(l.qty * l.price))
const tradeOf = (l: Line): string => {
  const n = l.name.toLowerCase()
  if (/soft wash|pressure|exterior cleaning|siding/.test(n)) return 'soft_wash_pressure_washing'
  if (/construction cleaning|interior|window/.test(n)) return 'construction_cleaning'
  if (/tractor|grad|haul|fill/.test(n)) return 'tractor_land_work'
  if (/leaf|clean/.test(n)) return 'clean_up'
  if (/mow|aeration|overseed/.test(n)) return 'lawn_care'
  return 'landscaping'
}
const TRADE_LABEL: Record<string, string> = { lawn_care: 'Lawn care', landscaping: 'Landscaping', clean_up: 'Clean-up', tractor_land_work: 'Tractor / land work', soft_wash_pressure_washing: 'Soft wash / pressure washing', construction_cleaning: 'Construction cleaning' }
const crewFor = (trade: string) => (trade === 'soft_wash_pressure_washing' || trade === 'construction_cleaning' || trade === 'clean_up' ? CREW_WASH : CREW_MOW)

let proposalSeq = 3
let quoteN = 0
type Deal = { key: string; oppId: string; propId: string; leadId: string; total: number; proposalId: string | null; lines: Line[]; projectId?: string; jobId?: string; cust: Cust }
function deal(o: {
  key: string; cust: Cust; rep: Person | { id: string }; source: string; leadAt: string; service: string; lines?: Line[];
  quote?: 'draft' | 'sent' | 'viewed' | 'accepted' | 'declined'; sentAt?: string; viewedAt?: string; decidedAt?: string; declinedReason?: string; scope?: string; propId?: string; addr?: string; notes?: string
}): Deal {
  const leadId = uid(`lead:${o.key}`)
  const oppId = uid(`opp:${o.key}`)
  const propId = o.propId ?? o.cust.propId
  const addr = o.addr ?? o.cust.addr
  const won = o.quote === 'accepted'
  const lost = o.quote === 'declined'
  const lines = o.lines ?? []
  const total = money(lines.reduce((s, l) => s + lineTotal(l), 0))
  const num = o.quote ? `P-${String(proposalSeq).padStart(5, '0')}` : null
  call('deal', { k: o.key, cu: o.cust.id, p: propId, rep: o.rep.id, src: o.source, svc: o.service, la: o.leadAt, q: o.quote ?? null, sa: o.quote && o.quote !== 'draft' ? o.sentAt : null, va: o.viewedAt ?? null, da: o.decidedAt ?? null, dr: o.declinedReason ?? null, notes: o.notes ?? null, num, scope: o.scope ?? null,
    L: lines.map((l) => trim([lineCode(l), l.qty, null, null, l.sqft ?? null, l.tpl ?? null, l.planStart ?? null, l.planWeekday ?? null])) })
  add('leads', { id: leadId, org_id: ORG, status: won ? 'won' : lost ? 'lost' : o.quote ? 'estimate_sent' : 'contacted', source: o.source, channel: o.source === 'web' ? 'inbound' : null, homeowner_name: o.cust.name, phone: o.cust.phone, email: o.cust.email, address_text: addr, lat: o.cust.lat, lng: o.cust.lng, service_requested: o.service, owner_user_id: o.rep.id, customer_id: o.cust.id, category: o.cust.category, raw_payload: { sample: true }, created_at: o.leadAt })
  add('opportunities', { id: oppId, org_id: ORG, customer_id: o.cust.id, lead_id: leadId, owner_user_id: o.rep.id, setter_user_id: o.rep.id, status: won ? 'won' : lost ? 'lost' : 'open', project_type: 'other', address_text: addr, lat: o.cust.lat, lng: o.cust.lng, notes: o.notes ?? null, job_source: 'retail', estimated_value: total || null, is_self_generated: true, self_generated_source: 'manual', property_id: propId, created_at: o.leadAt })
  let proposalId: string | null = null
  if (o.quote) {
    proposalId = uid(`proposal:${o.key}`)
    quoteN += 1
    add('proposals', {
      id: proposalId, org_id: ORG, opportunity_id: oppId, title: 'Quote', status: o.quote, proposal_number: `P-${String(proposalSeq++).padStart(5, '0')}`,
      subtotal: total, total, taxable_subtotal: 0, tax_rate: 0, tax_amount: 0, tax_lines: [], tax_exempt: false, discount_amount: 0, discount_percent: 0, financed_contract_total: total,
      customer_name: o.cust.name, customer_email: o.cust.email, customer_phone: o.cust.phone, customer_address: addr, scope_of_work: o.scope ?? lines.map((l) => l.name).join(', '),
      pricebook_id: PRICEBOOK, accent_color: '#4f46e5', created_by: o.rep.id, created_at: o.leadAt,
      sent_at: o.quote === 'draft' ? null : o.sentAt ?? null, pdf_generated_at: o.quote === 'draft' ? null : o.sentAt ?? null,
      viewed_at: o.viewedAt ?? (o.quote === 'accepted' || o.quote === 'declined' ? o.sentAt ?? null : null),
      accepted_at: won ? o.decidedAt ?? null : null, declined_at: lost ? o.decidedAt ?? null : null, declined_reason: lost ? o.declinedReason ?? 'Went with another company' : null,
    })
    lines.forEach((l, i) => {
      add('proposal_line_items', {
        id: uid(`pli:${o.key}:${i}`), org_id: ORG, proposal_id: proposalId, pricebook_item_id: l.item?.id ?? null, category: 'addons', name: l.name, description: l.desc ?? '', unit: l.unit, quantity: l.qty, unit_price: l.price, line_total: lineTotal(l),
        is_adder: true, show_on_pdf: false, show_to_customer: false, sort_order: i, taxable: true, price_option_key: l.optKey ?? null, price_option_name: l.optName ?? null, price_option_price: l.optKey ? l.price : null,
        measured_sqft: l.sqft ?? null, service_plan_template_id: l.tpl ?? null, plan_start_date: l.planStart ?? null, plan_weekday: l.planWeekday ?? null, created_at: o.leadAt,
      })
    })
  }
  return { key: o.key, oppId, propId, leadId, total, proposalId, lines, cust: o.cust }
}

type JobStatus = 'sold' | 'scheduled' | 'in_progress' | 'complete' | 'collected'
type WorkPlan = { trade: string; title: string; desc?: string; status: 'pending' | 'scheduled' | 'in_progress' | 'completed'; date: string | null; days?: number; crew?: string | null; start?: string }
function sell(d: Deal, o: { rep: { id: string }; saleDate: string; status: JobStatus; scheduled?: string | null; started?: string | null; completed?: string | null; work: WorkPlan[]; notes?: string; po?: string; category?: string }): string {
  const projectId = uid(`project:${d.key}`)
  const jobId = uid(`job:${d.key}`)
  jobKeys.set(jobId, `job:${d.key}`)
  const signedAt = at(o.saleDate, hm(between(10, 18), between(0, 59)))
  call('sell', { k: d.key, rep: o.rep.id, sd: o.saleDate, signed: signedAt, st: o.status, sch: o.scheduled ?? null, stt: o.started ?? null, cmp: o.completed ?? null, notes: o.notes ?? null, po: o.po ?? null, cat: o.category ?? null,
    W: o.work.map((w) => trim([w.trade, w.title, w.desc ?? null, w.status, w.date, w.days ?? null, w.crew === undefined ? crewFor(w.trade) : w.crew, w.start ?? null])) })
  add('order_form_contracts', {
    id: uid(`contract:${d.oppId}`), org_id: ORG, opportunity_id: d.oppId, proposal_id: d.proposalId, status: 'completed', agreement_type: 'installation', customer_name: d.cust.name, customer_email: d.cust.email, customer_phone: d.cust.phone,
    project_address: d.cust.addr, project_cost: d.total, deposit_amount: 0, payment_method: 'other', scope_other: d.lines.map((l) => l.name).join(', ').slice(0, 1000), notes: SAMPLE_NOTE,
    customer_print_name: d.cust.name, customer_signature_data: `typed:${d.cust.name}`, customer_signed_at: signedAt, signing_finalized_at: signedAt, created_by: o.rep.id, created_at: signedAt,
  })
  add('projects', { id: projectId, org_id: ORG, customer_id: d.cust.id, lead_id: d.leadId, owner_user_id: o.rep.id, status: o.status === 'collected' || o.status === 'complete' ? 'complete' : 'in_progress', project_type: 'mixed', address_text: d.cust.addr, scope_of_work: d.lines.map((l) => l.name).join(', '), opportunity_id: d.oppId, notes: `Contract signed on ${o.saleDate}`, contract_uploaded_at: signedAt, created_at: signedAt })
  const trades = Array.from(new Set(o.work.map((w) => w.trade)))
  add('production_jobs', {
    id: jobId, org_id: ORG, project_id: projectId, customer_id: d.cust.id, property_id: d.propId, job_number: 'pending', status: o.status, job_type: trades.length === 1 ? trades[0] : 'mixed', priority: 'normal',
    address_text: d.cust.addr, lat: d.cust.lat, lng: d.cust.lng, sale_amount: d.total, commission_comp_base: d.total, sale_date: o.saleDate, salesperson_id: o.rep.id, owner_user_id: P.dana.id,
    accepted_proposal_id: d.proposalId, scheduled_date: o.scheduled ?? null, started_at: o.started ? at(o.started, '07:30') : null, completed_at: o.completed ? at(o.completed, '15:30') : null,
    permit_required: false, permit_status: 'not_needed', materials_status: 'not_ordered', job_source: 'retail', created_by: o.rep.id, created_at: signedAt, internal_notes: o.notes ?? null,
    custom_fields: { sample: true }, payroll_settled_externally_at: at(TODAY, '08:00'), settled_externally_reason: 'Sample data', customer_po: o.po ?? null, category: o.category ?? d.cust.category,
    deposit_required_percent: 0, allow_close_with_balance: false, portal_show_crew_photos: false,
  })
  work(`job:${d.key}`, jobId, projectId, d.cust, d.propId, o.work, signedAt)
  d.projectId = projectId
  d.jobId = jobId
  return jobId
}
const jobKeys = new Map<string, string>()
function work(jobKey: string, jobId: string, projectId: string, cust: Cust, propId: string, plans: WorkPlan[], createdAt: string) {
  for (const [i, w] of Array.from(plans.entries())) {
    add('work_orders', {
      id: uid(`wo:${jobKey}:${i}`), org_id: ORG, work_order_number: 'pending', project_id: projectId, job_id: jobId, customer_id: cust.id, property_id: propId, work_order_type: 'install', status: w.status, priority: 'normal',
      assigned_sub_id: w.crew === undefined ? crewFor(w.trade) : w.crew, address: cust.addr, title: w.title, description: w.desc ?? null, scheduled_date: w.date, scheduled_time_start: w.date ? w.start ?? '08:00' : null, install_days: w.days ?? 1,
      trade: w.trade, trade_source: 'manual', completed_at: w.status === 'completed' && w.date ? at(w.date, '15:00') : null, created_by: P.dana.id, created_at: createdAt, billable_to_customer: false, materials: [], before_photos: [], after_photos: [],
    })
  }
}
function costs(jobId: string, day: string, items: Array<[string, 'material' | 'labor' | 'subcontractor', number]>) {
  call('cost', { j: jobKeys.get(jobId)!, day, I: items.map(([d, t, a]) => [d, t, money(a)]) })
  items.forEach(([desc, type, amount], i) => add('job_cost_lines', { id: uid(`cost:${jobId}:${i}`), org_id: ORG, job_id: jobId, description: desc, amount: money(amount), cost_type: type, incurred_on: day, status: 'active', source: 'manual', approved: true, approved_by: P.dana.id, approved_at: at(day, '17:00'), created_by: P.dana.id, created_at: at(day, '17:00') }))
}
/** Job invoice (lines = what was sold, tax-included contract -> untaxed lines) + payments that settle it by the one paid rule. */
function jobInvoice(jobId: string, lines: Array<{ desc: string; qty: number; price: number }> | { from: string }, issued: string, dueDays: number, payments: Array<{ day: string; amount: number; method: string; payer?: string }>, po?: string) {
  call('jinv', { j: jobKeys.get(jobId)!, ...(Array.isArray(lines) ? { L: lines.map((l) => [l.desc, l.qty, l.price]) } : { from: lines.from }), iss: issued, due: addDaysYmd(issued, dueDays), P: payments.map((p) => trim([p.day, money(p.amount), p.method, p.payer ?? null])), po: po ?? null })
  if (!Array.isArray(lines)) lines = invLinesByKey.get(lines.from)!
  const invId = uid(`inv:${jobId}`)
  const total = cents(lines.reduce((s, l) => s + l.qty * l.price, 0))
  const paid = payments.reduce((s, p) => s + cents(p.amount), 0)
  const status = paid === 0 ? 'sent' : paid >= total ? 'paid' : 'partially_paid'
  add('job_invoices', { id: invId, job_id: jobId, org_id: ORG, invoice_number: null, status, invoice_kind: 'standard', issued_at: issued, due_at: addDaysYmd(issued, dueDays), sent_at: at(issued, '16:00'), subtotal_cents: total, total_cents: total, taxable_subtotal_cents: 0, tax_cents: 0, tax_lines: [], customer_po: po ?? null, sync_status: 'skipped', internal_note: SAMPLE_NOTE, created_by: P.dana.id, created_at: at(issued, '15:00') })
  lines.forEach((l, i) => add('job_invoice_items', { id: uid(`invi:${jobId}:${i}`), invoice_id: invId, description: l.desc, qty: l.qty, unit_price_cents: cents(l.price), line_total_cents: Math.round(l.qty * cents(l.price)), sort_order: i, taxable: false, created_at: at(issued, '15:00') }))
  payments.forEach((p, i) => {
    const payId = uid(`pay:${jobId}:${i}`)
    add('job_payments', { id: payId, job_id: jobId, org_id: ORG, paid_at: p.day, amount_cents: cents(p.amount), payment_type: 'payment', method: p.method, payer: 'homeowner', funding_status: 'cleared', idempotency_key: `sample:${payId}`, note: SAMPLE_NOTE, sync_status: 'skipped', created_by: P.dana.id, created_at: at(p.day, '12:00') })
    add('invoice_payments', { id: uid(`ip:${jobId}:${i}`), invoice_id: invId, job_payment_id: payId, applied_cents: cents(p.amount), created_by: P.dana.id, created_at: at(p.day, '12:00') })
  })
}
const invLinesByKey = new Map<string, Array<{ desc: string; qty: number; price: number }>>()
const invLines = (d: Deal): { from: string } => {
  invLinesByKey.set(d.key, d.lines.filter((l) => !l.tpl).map((l) => ({ desc: l.desc ? `${l.name} - ${l.desc}` : l.name, qty: l.qty, price: l.price })))
  return { from: d.key }
}
function note(o: { key: string; body: string; at: string; user: { id: string }; jobId?: string; customerId?: string; leadId?: string; oppId?: string; projectId?: string; type?: string; outcome?: string }) {
  if (o.jobId && !o.customerId && !o.projectId) {
    // activities need a customer / deal / project / lead (CHECK): a job note also carries its customer and project, as the app's notes do.
    const job = tables.get('production_jobs')!.find((r) => r.id === o.jobId)!
    o = { ...o, customerId: job.customer_id as string, projectId: job.project_id as string }
  }
  call('note', { k: o.key, body: o.body, at: o.at, user: o.user.id, job: o.jobId ?? null, cust: o.jobId ? null : o.customerId ?? null, lead: o.leadId ?? null, opp: o.oppId ?? null, type: o.type ?? null, outcome: o.outcome ?? null })
  add('activities', { id: uid(`note:${o.key}`), org_id: ORG, user_id: o.user.id, type: o.type ?? 'note', body: o.body, production_job_id: o.jobId ?? null, customer_id: o.customerId ?? null, lead_id: o.leadId ?? null, opportunity_id: o.oppId ?? null, project_id: o.projectId ?? null, audience: 'team', origin: 'human', contact_outcome: o.outcome ?? null, created_at: o.at })
}

// ---------------------------------------------------------------------------------------------------------------------
// HISTORY: Jan - Nov 2026 completed and paid jobs, lost quotes, seasonality
// ---------------------------------------------------------------------------------------------------------------------
const FIRST = ['James', 'Mary', 'Robert', 'Patricia', 'Michael', 'Jennifer', 'William', 'Linda', 'David', 'Barbara', 'Richard', 'Susan', 'Joseph', 'Karen', 'Charles', 'Nancy', 'Thomas', 'Lisa', 'Daniel', 'Betty', 'Mark', 'Sandra', 'Paul', 'Ashley', 'Steven', 'Donna', 'Andrew', 'Carol', 'Kenneth', 'Michelle', 'George', 'Emily', 'Brian', 'Amanda', 'Edward', 'Melissa']
const LAST = ['Harper', 'Delgado', 'Whitman', 'Calloway', 'Sutton', 'Bramlett', 'Pittman', 'Ingram', 'Faircloth', 'Langston', 'Strickland', 'Revell', 'McKenzie', 'Tolar', 'Gainer', 'Sapp', 'Crum', 'Ashby', 'Vickers', 'Pelt', 'Kersey', 'Moody', 'Raulerson', 'Hightower', 'Dukes', 'Tharpe', 'Barwick', 'Lollie', 'Nix', 'Rowell']
const COMMERCIAL = ['Wakulla Medical Plaza', 'Harbor Pointe Apartments', 'Coastal Storage Center', 'St. Marks Marina Office', 'Live Oak Professional Park', 'Gulf Coast Credit Union - Crawfordville', 'Shadeville Church of God', 'Woodville Plaza']
const MONTH_JOBS = [3, 4, 7, 9, 10, 9, 8, 8, 7, 7, 6] // Jan..Nov: busier spring and summer
const MONTH_LOST = [1, 2, 3, 4, 4, 3, 3, 3, 3, 2, 2]
type Kind = 'cleanup' | 'softwash' | 'sod' | 'hardscape' | 'irrigation' | 'commercial' | 'install' | 'aeration'
const KIND_BY_SEASON = (m: number): Kind[] =>
  m <= 2 ? ['cleanup', 'softwash', 'irrigation', 'hardscape', 'commercial'] : m <= 5 ? ['cleanup', 'sod', 'install', 'irrigation', 'hardscape', 'softwash', 'commercial', 'install'] : m <= 8 ? ['sod', 'softwash', 'irrigation', 'hardscape', 'install', 'commercial', 'softwash'] : ['aeration', 'cleanup', 'softwash', 'irrigation', 'commercial', 'hardscape']
function linesFor(k: Kind): { lines: Line[]; costPct: number; subPct: number; service: string } {
  switch (k) {
    case 'cleanup': return { lines: [L.mulch(between(6, 18)), L.hedge(between(3, 8)), L.leafCleanup(between(2, 5)), L.haul(between(1, 3))], costPct: 0.5, subPct: 0, service: 'Yard cleanup and mulch' }
    case 'softwash': return { lines: [rnd() < 0.5 ? L.softWashLarge() : L.softWashSmall(), L.pressureDriveway(), ...(rnd() < 0.4 ? [L.roofSoftWash()] : [])], costPct: 0.34, subPct: 0, service: 'House wash and driveway' }
    case 'sod': return { lines: [L.sod(between(8, 24)), L.rough(between(3, 8)), L.haul(between(2, 5)), L.fill(between(2, 6))], costPct: 0.56, subPct: 0, service: 'New sod and grading' }
    case 'hardscape': return { lines: [L.pavers(between(260, 640)), L.final(between(2, 5)), ...(rnd() < 0.5 ? [L.retainingWall(between(20, 60))] : [])], costPct: 0.4, subPct: 0.2, service: 'Paver patio' }
    case 'irrigation': { const z = between(2, 6); return { lines: [L.irrigationInspect(), L.sprinklerRepair(z), L.sprinklerHeads(between(3, 12)), ...(rnd() < 0.5 ? [L.backflow()] : [])], costPct: 0.36, subPct: 0, service: 'Sprinkler system not working' } }
    case 'commercial': { const s = between(9000, 32000); return { lines: [L.pressureCommercial(s, 0.18), L.extClean(between(4, 10))], costPct: 0.42, subPct: 0, service: 'Commercial pressure washing' } }
    case 'install': return { lines: [L.stdPlants(between(1, 3)), L.smallPlants(between(0, 2) || 1), L.mulch(between(5, 12)), L.palm(between(2, 6))], costPct: 0.5, subPct: 0, service: 'Landscape bed install' }
    case 'aeration': return { lines: [L.aeration(), L.overseed(), L.irrigationInspect()], costPct: 0.32, subPct: 0, service: 'Aeration and overseed' }
  }
}
const REPS: Array<[Person | { id: string; key: string }, number, number]> = [
  // rep, share of quotes, close rate
  [P.marcus, 0.36, 0.72],
  [P.kayla, 0.27, 0.62],
  [P.jordan, 0.2, 0.42],
  [{ id: EVAN, key: 'evan' }, 0.17, 0.8],
]
function pickRep(): [{ id: string; key: string }, number] {
  let r = rnd()
  for (const [p, share, close] of REPS) {
    if ((r -= share) <= 0) return [p, close]
  }
  return [REPS[0][0], REPS[0][2]]
}
const histPool: Cust[] = []
for (let i = 0; i < 34; i++) {
  const name = i < 6 ? COMMERCIAL[i] : `${FIRST[i % FIRST.length]} ${LAST[(i * 7) % LAST.length]}`
  histPool.push(customer(`hist:${i}`, name, i < 6 ? 'commercial' : 'residential', { created: at(`2026-01-${String(5 + (i % 20)).padStart(2, '0')}`, '10:00') }))
}
const methods = ['check', 'card', 'ach', 'check', 'card']
let histN = 0
for (let m = 1; m <= 11; m++) {
  const mm = String(m).padStart(2, '0')
  const total = MONTH_JOBS[m - 1] + MONTH_LOST[m - 1]
  let wonLeft = MONTH_JOBS[m - 1]
  for (let j = 0; j < total; j++) {
    histN += 1
    const key = `hist:${m}:${j}`
    const saleDay = `2026-${mm}-${String(between(2, 26)).padStart(2, '0')}`
    const kind = pick(KIND_BY_SEASON(m))
    const commercialKind = kind === 'commercial'
    const cust = commercialKind ? histPool[between(0, 5)] : histPool[between(6, histPool.length - 1)]
    const [rep, close] = pickRep()
    const spec = linesFor(kind)
    const leadAt = at(addDaysYmd(saleDay, -between(8, 20)), '11:00')
    const sentAt = at(addDaysYmd(saleDay, -between(3, 7)), '15:00')
    const wins = wonLeft > 0 && (rnd() < close || total - j <= wonLeft)
    const source = pick(['web', 'referral', 'call_in', 'door_to_door', 'web'])
    if (!wins) {
      deal({ key, cust, rep, source, leadAt, service: spec.service, lines: spec.lines, quote: 'declined', sentAt, decidedAt: at(addDaysYmd(saleDay, 2), '10:00'), declinedReason: pick(['Price too high', 'Went with another company', 'Decided to wait until spring', 'Doing it themselves']) })
      continue
    }
    wonLeft -= 1
    const days = kind === 'hardscape' || kind === 'sod' ? between(2, 3) : 1
    let start = addDaysYmd(saleDay, between(5, 18))
    if (addDaysYmd(start, days - 1) >= '2026-12-01') start = addDaysYmd('2026-12-01', -days) // keep history strictly before December
    if (start < saleDay) start = saleDay
    const done = addDaysYmd(start, days - 1)
    const d = deal({ key, cust, rep, source, leadAt, service: spec.service, lines: spec.lines, quote: 'accepted', sentAt, decidedAt: at(saleDay, '14:00') })
    const trades = Array.from(new Set(d.lines.map(tradeOf)))
    const issued = addDaysYmd(done, 1)
    const late = rnd() < 0.15
    const payDay = addDaysYmd(issued, late ? between(35, 60) : between(2, 18))
    const unpaid = (m === 11 && rnd() < 0.35) || payDay > '2026-12-16'
    // Not paid yet = complete, not collected (paid in full is decided by payments vs sale amount only).
    const jobId = sell(d, { rep, saleDate: saleDay, status: unpaid ? 'complete' : 'collected', scheduled: start, started: start, completed: done, work: trades.map((t) => ({ trade: t, title: `${TRADE_LABEL[t]} - ${spec.service.toLowerCase()}`, status: 'completed', date: start, days: days > 1 ? 2 : 1 })) })
    const mat = d.total * spec.costPct * 0.45
    const lab = d.total * spec.costPct * 0.55
    costs(jobId, done, [
      [kind === 'softwash' || kind === 'commercial' ? 'Sodium hypochlorite, surfactant, fuel' : kind === 'irrigation' ? 'Heads, fittings, PVC, wire nuts (SiteOne)' : 'Materials (SiteOne / nursery)', 'material', mat],
      ['Crew labor', 'labor', lab],
      ...(spec.subPct > 0 ? [['Paver base and compaction sub (Wakulla Hardscapes)', 'subcontractor', d.total * spec.subPct] as [string, 'subcontractor', number]] : []),
    ])
    jobInvoice(jobId, invLines(d), issued, 15, unpaid ? [] : [{ day: payDay, amount: d.total, method: pick(methods) }])
    if (kind === 'irrigation' && rnd() < 0.7) note({ key: `${key}:irr`, body: pick(['Zone 3 head broken by mower - replaced with Rain Bird 5004, adjusted arc.', 'Backflow test due in March. Customer wants a reminder.', 'Controller in garage, rain sensor was disconnected - reconnected and tested.', 'Zone 2 valve sticking, replaced diaphragm. All zones run 15 min.']), at: at(done, '16:10'), user: P.carlos, jobId })
  }
}

// Lost quotes for the current pipeline so win rate has a December denominator too
// ---------------------------------------------------------------------------------------------------------------------
// STORY: the people and jobs the demo walks through (all relative to TODAY = Thu 2026-12-17)
// ---------------------------------------------------------------------------------------------------------------------
// Residential plan customers (plain plans are the majority)
type PlanSpec = { key: string; name: string; tpl: string; seasons: Season[]; price: number; basis: 'per_visit' | 'per_month'; weekday: number; start: string; desc?: string; fields: Row; included?: IncludedService[]; planName?: string }
const plans: PlanSpec[] = [
  { key: 'r1', name: 'Linda Carver', tpl: TPL_WEEKLY, seasons: YEAR_WEEKLY, price: 55, basis: 'per_visit', weekday: 1, start: '2026-04-06', desc: 'Weekly all year (customer asked to stay weekly in winter). Includes a sprinkler check each visit.', fields: yard(true, 6, '4471', true, 'Garage, left wall (Rachio)', null) },
  { key: 'r2', name: 'James and Paula Odom', tpl: TPL_WEEKLY, seasons: FL_SEASONS, price: 50, basis: 'per_visit', weekday: 2, start: '2026-05-05', fields: yard(true, 4, null, false, 'Side of house by the hose bib', 'Mow after 8am only (HOA)') },
  { key: 'r3', name: 'Hector Alvarez', tpl: TPL_BIWEEKLY, seasons: YEAR_BIWEEKLY, price: 65, basis: 'per_visit', weekday: 3, start: '2026-06-03', fields: yard(false, null, '1990#', true, null, null) },
  { key: 'r4', name: 'Grace Whitaker', tpl: TPL_WEEKLY, seasons: FL_SEASONS, price: 45, basis: 'per_visit', weekday: 4, start: '2026-04-02', fields: yard(true, 5, null, false, 'Back porch', 'No trailers on street; clippings must be bagged') },
  { key: 'r5', name: 'Robert Haynes', tpl: TPL_WEEKLY, seasons: FL_SEASONS, price: 180, basis: 'per_month', weekday: 5, start: '2026-05-01', desc: 'Flat monthly price for weekly / bi-weekly mowing.', fields: yard(true, 8, '0817', false, 'Pump house', null) },
  { key: 'r6', name: 'Marisol Ortega', tpl: TPL_BIWEEKLY, seasons: YEAR_BIWEEKLY, price: 60, basis: 'per_visit', weekday: 1, start: '2026-07-06', fields: yard(false, null, null, true, null, null) },
  { key: 'r7', name: 'Dennis Pruitt', tpl: TPL_WEEKLY, seasons: YEAR_WEEKLY, price: 65, basis: 'per_visit', weekday: 2, start: '2026-03-03', desc: 'Weekly all year, large lot. Sprinkler system serviced by us.', fields: yard(true, 9, '2468', true, 'Garage', null) },
  { key: 'r8', name: 'Sandra Kim', tpl: TPL_BIWEEKLY, seasons: YEAR_BIWEEKLY, price: 130, basis: 'per_month', weekday: 4, start: '2026-06-04', desc: 'Flat monthly price, every 2 weeks.', fields: yard(false, null, null, false, null, 'Golf-cart community: park in driveway') },
  { key: 'r9', name: 'Tom Lassiter', tpl: TPL_WEEKLY, seasons: FL_SEASONS, price: 55, basis: 'per_visit', weekday: 3, start: '2026-04-01', fields: yard(true, 7, '5150', false, 'Garage, Hunter X-Core', null) },
  { key: 'r10', name: 'Brenda Hollis', tpl: TPL_WEEKLY, seasons: FL_SEASONS, price: 60, basis: 'per_visit', weekday: 5, start: '2026-08-07', fields: yard(true, 3, null, true, 'Front flower bed box', null) },
  { key: 'p1', name: 'Whitney Harmon', tpl: TPL_GOLD, seasons: [{ from: '01-01', to: '12-31', frequency: 'none' }], price: 329, basis: 'per_month', weekday: 3, start: '2026-03-04', included: GOLD_SERVICES, planName: 'Gold package', fields: yard(true, 6, '7733', false, 'Garage', null) },
  { key: 'p3', name: 'Denise Langston', tpl: TPL_SILVER, seasons: [{ from: '01-01', to: '12-31', frequency: 'none' }], price: SILVER_PRICE, basis: 'per_month', weekday: 2, start: '2026-06-02', included: SILVER_SERVICES, planName: 'Silver package', fields: yard(true, 5, null, false, 'Garage', null) },
  { key: 'p2', name: 'Albert Nguyen', tpl: TPL_BRONZE, seasons: [{ from: '01-01', to: '12-31', frequency: 'none' }], price: 169, basis: 'per_month', weekday: 4, start: '2026-05-07', included: BRONZE_SERVICES, planName: 'Bronze package', fields: yard(false, null, null, true, null, null) },
]

// More regular mowing customers signed this fall (fills each weekday's route; most residential clients are on a plain plan)
const MORE_NAMES = ['Carl Whitfield', 'Joan Sapp', 'Peter Raulerson', 'Rhonda Kersey', 'Victor Tharpe', 'Lorraine Dukes', 'Gary Hightower', 'Teresa Barwick', 'Wade Strickland', 'Monica Pelt', 'Floyd Nix', 'Darlene Ashby', 'Roger Faircloth', 'Annette Revell']
MORE_NAMES.forEach((name, i) => {
  const kind = i % 3
  const start = addDaysYmd('2026-09-07', i * 6)
  plans.push({
    key: `r${11 + i}`, name, tpl: kind === 1 ? TPL_BIWEEKLY : TPL_WEEKLY, seasons: kind === 1 ? YEAR_BIWEEKLY : kind === 2 ? YEAR_WEEKLY : FL_SEASONS,
    price: [45, 50, 55, 60, 65][i % 5], basis: 'per_visit', weekday: 1 + (i % 5), start,
    desc: kind === 2 ? 'Weekly all year.' : undefined,
    fields: yard(i % 2 === 0, i % 2 === 0 ? 3 + (i % 6) : null, i % 4 === 0 ? String(1000 + i * 137) : null, i % 3 === 0, i % 2 === 0 ? pick(['Garage', 'Side of house', 'Back porch', 'Utility room']) : null, i % 5 === 0 ? 'Mow after 8am; no blowing clippings into the street' : null),
  })
})
type PlanRow = { id: string; cust: Cust; propId: string; spec: PlanSpec; name: string; crew: string }
const planRows: PlanRow[] = []
function makePlan(spec: PlanSpec, cust: Cust, propId: string, soldBy: { id: string }): PlanRow {
  const id = uid(`plan:${spec.key}`)
  const name = spec.planName ?? (spec.tpl === TPL_BIWEEKLY ? 'Bi-weekly mowing' : spec.key.startsWith('lot') ? 'Lot mowing until sold' : 'Weekly mowing')
  const pkg = spec.included ?? null
  call('plan', { k: spec.key, cu: cust.id, p: propId, tpl: spec.tpl, name, desc: spec.desc ?? null, price: spec.price, basis: spec.basis, wd: spec.weekday, start: spec.start, seasons: spec.seasons,
    inc: pkg, term: pkg ? lastDayOfTerm(spec.start, 12) : null, sold: soldBy.id, created: at(addDaysYmd(spec.start, -6), '10:00'), lines: pkg ? [] : MOW_LINES })
  add('service_plans', {
    id, org_id: ORG, customer_id: cust.id, property_id: propId, template_id: spec.tpl, template_version: 1, trade: 'lawn_care', name, description: spec.desc ?? null, price: spec.price, billing_basis: spec.basis, taxable: false,
    pricing: pkg ? { tiers: [{ key: 'monthly', label: 'Monthly', price: spec.price, conditions: [], billingBasis: 'per_month' }], fields: [], allowCustom: true } : { tiers: [], fields: [], allowCustom: true }, pricing_inputs: {}, tier_key: pkg ? 'monthly' : null,
    steps: [], status: 'active', start_date: spec.start, end_date: null, seasons: spec.seasons, preferred_weekday: spec.weekday, default_sub_id: CREW_MOW, created_by: P.dana.id, updated_by: P.dana.id, created_at: at(addDaysYmd(spec.start, -6), '10:00'),
    service_lines: pkg ? [] : MOW_LINES, one_off: false, sold_by_user_id: soldBy.id, included_services: pkg ?? [], term_end_date: pkg ? lastDayOfTerm(spec.start, 12) : null,
  })
  const row = { id, cust, propId, spec, name, crew: CREW_MOW }
  planRows.push(row)
  return row
}
function lastDayOfTerm(start: string, months: number): string {
  let y = Number(start.slice(0, 4))
  let m = Number(start.slice(5, 7)) + months // first month after the term
  while (m > 12) { m -= 12; y += 1 }
  return addDaysYmd(`${y}-${String(m).padStart(2, '0')}-01`, -1)
}

const repCycle = [P.marcus, P.kayla, P.marcus, P.jordan, P.kayla]
plans.forEach((spec, i) => {
  const cust = customer(spec.key, spec.name, 'residential', { created: at(addDaysYmd(spec.start, -10), '10:00'), fields: spec.fields })
  const rep = repCycle[i % repCycle.length]
  // A won deal so the customer shows on the Customers tab (sold through the app's "New customer + plan" door: no quote, no contract).
  call('planopp', { k: spec.key, rep: rep.id, notes: `Signed up for ${spec.planName ?? 'mowing service'}`, created: at(addDaysYmd(spec.start, -10), '10:00') })
  add('opportunities', { id: uid(`opp:plan:${spec.key}`), org_id: ORG, customer_id: cust.id, owner_user_id: rep.id, setter_user_id: rep.id, status: 'won', project_type: 'other', address_text: cust.addr, lat: cust.lat, lng: cust.lng, notes: `Signed up for ${spec.planName ?? 'mowing service'}`, job_source: 'retail', is_self_generated: true, self_generated_source: 'manual', property_id: cust.propId, created_at: at(addDaysYmd(spec.start, -10), '10:00') })
  makePlan(spec, cust, cust.propId, rep)
})

// Commercial grounds contracts (flat monthly, weekly visits all year): the steady base a 20+ person crew company runs on.
const COMMERCIAL_PLANS: Array<[number, string, number, number, string]> = [
  [0, 'cp1', 1450, 2, '2026-02-03'], // Wakulla Medical Plaza
  [1, 'cp2', 3200, 3, '2026-01-07'], // Harbor Pointe Apartments
  [4, 'cp3', 2100, 4, '2026-03-05'], // Live Oak Professional Park
  [2, 'cp4', 900, 5, '2026-04-03'], // Coastal Storage Center
]
for (const [i, key, price, weekday, start] of COMMERCIAL_PLANS) {
  const cust = histPool[i]
  makePlan({ key, name: cust.name, tpl: null as unknown as string, seasons: YEAR_WEEKLY, price, basis: 'per_month', weekday, start, fields: {}, planName: 'Commercial grounds maintenance', desc: 'Weekly mow, edge, blow and beds; shrub trim monthly; irrigation check and sprinkler head repairs each visit.' }, cust, cust.propId, i % 2 === 0 ? P.kayla : P.marcus)
}

// Builders --------------------------------------------------------------------------------------------------------------
const GULF = customer('builder:gulf', 'Gulf Breeze Homes', 'new_build', { created: at('2026-02-10', '09:00'), street: '2200 Commerce Blvd' })
// Heron Pointe: 6 historical lots, all paid
const heron = ['12', '13', '14', '15', '16', '17'].map((lot, i) => ({ lot, ...lotProperty(GULF, 'Heron Pointe', lot, `${20 + i * 4} Heron Pointe Dr`, at('2026-03-02', '09:00')) }))
// Magnolia Bluff: 4 current lots
const magnolia = ['1', '2', '3', '4'].map((lot, i) => ({ lot, ...lotProperty(GULF, 'Magnolia Bluff', lot, `${101 + i * 6} Magnolia Bluff Way`, at('2026-11-02', '09:00')) }))
const DRH: Cust = { key: 'drh', id: DR_HORTON, name: 'D.R. Horton', email: null, phone: null, addr: '3310 Gold Finch Trail, Tallahassee, FL 32301', propId: '', lat: 30.43, lng: -84.25, category: 'new_build' }

type LotStep = { kind: 'Rough clean' | 'Final clean' | 'Touch-up clean' | 'Final grade' | 'Sod'; status: WorkPlan['status']; date: string | null }
function lotJob(key: string, builder: Cust, prop: { id: string; addr: string }, sqft: number, steps: LotStep[], o: { created: string; invoice?: { issued: string; paid?: string }; po?: string; jobStatus: JobStatus; notes?: string }) {
  const projectId = uid(`project:lot:${key}`)
  const jobId = uid(`job:lot:${key}`)
  jobKeys.set(jobId, `job:lot:${key}`)
  const cust = { ...builder, addr: prop.addr }
  add('projects', { id: projectId, org_id: ORG, customer_id: builder.id, owner_user_id: EVAN, status: o.jobStatus === 'collected' || o.jobStatus === 'complete' ? 'complete' : 'in_progress', project_type: 'mixed', address_text: prop.addr, created_at: o.created })
  const trades = Array.from(new Set(steps.map((s) => (s.kind === 'Final grade' ? 'tractor_land_work' : s.kind === 'Sod' ? 'landscaping' : 'construction_cleaning'))))
  const doneDates = steps.filter((s) => s.status === 'completed' && s.date).map((s) => s.date!) as string[]
  const lastDone = doneDates.sort().at(-1) ?? null
  const firstDate = steps.map((s) => s.date).filter(Boolean).sort()[0] ?? null
  add('production_jobs', {
    id: jobId, org_id: ORG, project_id: projectId, customer_id: builder.id, property_id: prop.id, lot_property_id: prop.id, job_number: 'pending', status: o.jobStatus, job_type: trades.length === 1 ? trades[0] : 'mixed', priority: 'normal',
    address_text: prop.addr, scheduled_date: firstDate, started_at: firstDate && firstDate <= TODAY && o.jobStatus !== 'sold' && o.jobStatus !== 'scheduled' ? at(firstDate as string, '07:30') : null, completed_at: (o.jobStatus === 'complete' || o.jobStatus === 'collected') && lastDone ? at(lastDone, '15:30') : null,
    permit_required: false, permit_status: 'not_needed', materials_status: 'not_ordered', job_source: 'retail', owner_user_id: P.dana.id, created_by: EVAN, created_at: o.created, internal_notes: o.notes ?? null,
    custom_fields: { sample: true }, payroll_settled_externally_at: at(TODAY, '08:00'), settled_externally_reason: 'Sample data', customer_po: o.po ?? null, category: 'new_build', deposit_required_percent: 0, allow_close_with_balance: false, portal_show_crew_photos: false,
  })
  const W = steps.map((s) => ({
    trade: s.kind === 'Final grade' ? 'tractor_land_work' : s.kind === 'Sod' ? 'landscaping' : 'construction_cleaning',
    title: s.kind === 'Final grade' ? 'Tractor / land work - final grade' : s.kind === 'Sod' ? 'Landscaping - sod front and back' : `Construction cleaning - ${s.kind.toLowerCase()}`,
    desc: s.kind.includes('clean') ? `${sqft.toLocaleString('en-US')} sq ft new build` : null,
    status: s.status, date: s.date, crew: s.status === 'pending' ? null : undefined,
  } as WorkPlan))
  call('lotjob', { k: key, p: prop.id, created: o.created, st: o.jobStatus, sch: firstDate, stt: firstDate && firstDate <= TODAY && o.jobStatus !== 'sold' && o.jobStatus !== 'scheduled' ? firstDate : null,
    cmp: (o.jobStatus === 'complete' || o.jobStatus === 'collected') && lastDone ? lastDone : null, po: o.po ?? null, notes: o.notes ?? null,
    W: W.map((w) => trim([w.trade, w.title, w.desc ?? null, w.status, w.date, null, w.crew === undefined ? crewFor(w.trade) : w.crew])) })
  work(`job:lot:${key}`, jobId, projectId, cust, prop.id, W, o.created)
  if (o.invoice) {
    const lines = steps.filter((s) => s.status === 'completed').map((s) => {
      if (s.kind === 'Final grade') return { desc: `${PB.finalGrade.name} - Lot ${key.split(':').at(-1)}`, qty: 3, price: PB.finalGrade.price }
      if (s.kind === 'Sod') return { desc: `${PB.sod.name} - front and back`, qty: 14, price: PB.sod.price }
      const l = L.constructionClean(s.kind as 'Rough clean', sqft)
      return { desc: `${l.name} (${l.desc})`, qty: sqft, price: l.price }
    })
    const total = lines.reduce((s, l) => s + l.qty * l.price, 0)
    jobInvoice(jobId, lines, o.invoice.issued, 30, o.invoice.paid ? [{ day: o.invoice.paid, amount: money(total), method: 'ach', payer: 'builder' }] : [], o.po)
    const pays = tables.get('job_payments')!.filter((r) => r.job_id === jobId)
    for (const p of pays) p.payer = 'builder'
  }
  return { jobId, projectId }
}
// Heron Pointe history (Mar - Oct)
heron.forEach((h, i) => {
  const rough = `2026-${String(3 + i).padStart(2, '0')}-0${3 + (i % 5)}`
  const fin = addDaysYmd(rough, 9)
  const touch = addDaysYmd(fin, 6)
  const { jobId } = lotJob(`heron:${h.lot}`, GULF, h, 2100 + i * 140, [
    { kind: 'Rough clean', status: 'completed', date: rough },
    { kind: 'Final clean', status: 'completed', date: fin },
    { kind: 'Touch-up clean', status: 'completed', date: touch },
  ], { created: at(addDaysYmd(rough, -12), '09:00'), invoice: { issued: addDaysYmd(touch, 1), paid: addDaysYmd(touch, between(20, 40)) }, po: `GBH-HP-${h.lot}`, jobStatus: 'collected' })
  costs(jobId, touch, [['Cleaning supplies and trash bags', 'material', 85 + i * 6], ['Crew labor (3 visits)', 'labor', 310 + i * 20]])
})
// Wesley Park (D.R. Horton, the owner's real lots): stages across the board; lots 300 and 306 stay "Not started"
const wp = (lot: string) => WESLEY[lot]
{
  const j190 = lotJob('wesley:190', DRH, wp('190'), 2340, [
    { kind: 'Rough clean', status: 'completed', date: '2026-11-23' }, { kind: 'Final clean', status: 'completed', date: '2026-12-03' }, { kind: 'Touch-up clean', status: 'completed', date: '2026-12-09' },
  ], { created: at('2026-11-16', '09:00'), invoice: { issued: '2026-12-10', paid: '2026-12-15' }, po: 'DRH-WP-190', jobStatus: 'collected' })
  costs(j190.jobId, '2026-12-09', [['Cleaning supplies', 'material', 92], ['Crew labor (3 visits)', 'labor', 365]])
  const j263 = lotJob('wesley:263', DRH, wp('263'), 2180, [
    { kind: 'Rough clean', status: 'completed', date: '2026-11-09' }, { kind: 'Final clean', status: 'completed', date: '2026-11-18' },
  ], { created: at('2026-11-02', '09:00'), invoice: { issued: '2026-11-19', paid: '2026-12-14' }, po: 'DRH-WP-263', jobStatus: 'collected' })
  costs(j263.jobId, '2026-11-18', [['Cleaning supplies', 'material', 70], ['Crew labor (2 visits)', 'labor', 240]])
  lotJob('wesley:264', DRH, wp('264'), 2420, [
    { kind: 'Rough clean', status: 'completed', date: '2026-12-10' }, { kind: 'Final clean', status: 'scheduled', date: '2026-12-18' },
  ], { created: at('2026-12-01', '09:00'), jobStatus: 'in_progress', po: 'DRH-WP-264' })
  lotJob('wesley:265', DRH, wp('265'), 1980, [{ kind: 'Rough clean', status: 'scheduled', date: '2026-12-21' }], { created: at('2026-12-08', '09:00'), jobStatus: 'scheduled' })
  lotJob('wesley:266', DRH, wp('266'), 2260, [
    { kind: 'Rough clean', status: 'completed', date: '2026-10-26' }, { kind: 'Final clean', status: 'completed', date: '2026-11-04' }, { kind: 'Touch-up clean', status: 'completed', date: '2026-11-10' },
  ], { created: at('2026-10-19', '09:00'), jobStatus: 'complete', notes: 'Lot not sold yet: mowing every visit until closing.' })
  lotJob('wesley:291', DRH, wp('291'), 2510, [
    { kind: 'Final grade', status: 'completed', date: '2026-10-20' }, { kind: 'Sod', status: 'completed', date: '2026-10-22' }, { kind: 'Final clean', status: 'completed', date: '2026-11-02' },
  ], { created: at('2026-10-12', '09:00'), jobStatus: 'complete', notes: 'Builder asked for sod after final grade. Mowing until sold.' })
  lotJob('wesley:298', DRH, wp('298'), 2050, [
    { kind: 'Rough clean', status: 'completed', date: '2026-12-01' }, { kind: 'Final clean', status: 'completed', date: '2026-12-11' }, { kind: 'Touch-up clean', status: 'in_progress', date: TODAY },
  ], { created: at('2026-11-24', '09:00'), jobStatus: 'in_progress', po: 'DRH-WP-298' })
  // Mowing until sold on 266 and 291 (builder pays per cut)
  makePlan({ key: 'lot266', name: 'D.R. Horton', tpl: TPL_WEEKLY, seasons: FL_SEASONS, price: 45, basis: 'per_visit', weekday: 1, start: '2026-11-16', fields: {}, desc: 'Lot 266 - mow until sold, bill D.R. Horton' }, DRH, wp('266').id, P.marcus)
  makePlan({ key: 'lot291', name: 'D.R. Horton', tpl: TPL_WEEKLY, seasons: FL_SEASONS, price: 45, basis: 'per_visit', weekday: 1, start: '2026-11-09', fields: {}, desc: 'Lot 291 - mow until sold, bill D.R. Horton' }, DRH, wp('291').id, P.marcus)
}
// Magnolia Bluff (sample builder, current)
{
  const [m1, m2, m3, m4] = magnolia
  lotJob('magnolia:1', GULF, m1, 2600, [{ kind: 'Rough clean', status: 'completed', date: '2026-12-14' }, { kind: 'Final clean', status: 'scheduled', date: '2026-12-22' }], { created: at('2026-12-04', '09:00'), jobStatus: 'in_progress', po: 'GBH-MB-1' })
  lotJob('magnolia:2', GULF, m2, 2380, [{ kind: 'Rough clean', status: 'pending', date: null }], { created: at('2026-12-15', '09:00'), jobStatus: 'sold' })
  const j3 = lotJob('magnolia:3', GULF, m3, 2450, [
    { kind: 'Rough clean', status: 'completed', date: '2026-11-16' }, { kind: 'Final clean', status: 'completed', date: '2026-11-25' }, { kind: 'Touch-up clean', status: 'completed', date: '2026-12-02' },
  ], { created: at('2026-11-09', '09:00'), invoice: { issued: '2026-12-03' }, po: 'GBH-MB-3', jobStatus: 'complete' })
  costs(j3.jobId, '2026-12-02', [['Cleaning supplies', 'material', 96], ['Crew labor (3 visits)', 'labor', 380]])
  lotJob('magnolia:4', GULF, m4, 2290, [
    { kind: 'Rough clean', status: 'completed', date: '2026-11-02' }, { kind: 'Final clean', status: 'completed', date: '2026-11-11' }, { kind: 'Touch-up clean', status: 'completed', date: '2026-11-17' },
  ], { created: at('2026-10-27', '09:00'), jobStatus: 'complete' })
  makePlan({ key: 'lotmb4', name: 'Gulf Breeze Homes', tpl: TPL_WEEKLY, seasons: FL_SEASONS, price: 45, basis: 'per_visit', weekday: 1, start: '2026-11-23', fields: {}, desc: 'Lot 4 - mow until sold' }, GULF, m4.id, P.marcus)
}

// Signed jobs across every stage -------------------------------------------------------------------------------------------
const tom = custs.get('r9')!
{
  // 1. Scheduled this week: sprinkler repair (Tom Lassiter, also a weekly mowing customer)
  const d = deal({ key: 's1', cust: tom, rep: P.marcus, source: 'referral', leadAt: at('2026-12-07', '09:30'), service: 'Sprinklers not coming on in back yard', lines: [L.irrigationInspect(), L.sprinklerRepair(2), L.sprinklerHeads(6), L.backflow()], quote: 'accepted', sentAt: at('2026-12-08', '15:00'), decidedAt: at('2026-12-10', '18:40') })
  const job = sell(d, { rep: P.marcus, saleDate: '2026-12-10', status: 'scheduled', scheduled: '2026-12-18', work: [{ trade: 'landscaping', title: 'Sprinkler repair - zones 2 and 3', desc: 'Replace 6 heads, fix lateral leak in zone 3, run backflow test', status: 'scheduled', date: '2026-12-18', start: '09:00' }] })
  note({ key: 's1a', body: 'Zone 3 head broken by mower, lateral line leaking by the driveway. Backflow test due - do it the same visit.', at: at('2026-12-08', '14:20'), user: P.marcus, jobId: job, customerId: tom.id })
  note({ key: 's1b', body: 'Gate code 5150. Controller is the Hunter X-Core in the garage.', at: at('2026-12-11', '08:15'), user: P.dana, jobId: job })
}
{
  // 2. Scheduled next week: mulch, hedges, palms
  const c = customer('s2', 'Margaret Ellis', 'residential', { created: at('2026-12-01', '10:00'), fields: yard(true, 4, null, false, 'Garage', null) })
  const d = deal({ key: 's2', cust: c, rep: P.kayla, source: 'web', leadAt: at('2026-12-02', '10:00'), service: 'Mulch and hedge trimming before the holidays', lines: [L.mulch(9), L.hedge(5), L.palm(4), L.pineStraw(30)], quote: 'accepted', sentAt: at('2026-12-03', '16:00'), decidedAt: at('2026-12-07', '12:05') })
  const job = sell(d, { rep: P.kayla, saleDate: '2026-12-07', status: 'scheduled', scheduled: '2026-12-21', work: [{ trade: 'landscaping', title: 'Landscaping - mulch, hedge and palm trimming', status: 'scheduled', date: '2026-12-21' }] })
  note({ key: 's2a', body: 'Customer wants palms trimmed before family arrives on the 23rd. Watch the sprinkler heads in the front bed when mulching.', at: at('2026-12-07', '12:30'), user: P.kayla, jobId: job })
}
{
  // 3. HOA, scheduled next week (commercial pressure washing)
  const c = customer('s3', 'Coastal Cove HOA', 'commercial', { created: at('2026-11-20', '10:00'), fields: yard(true, 14, 'Call manager - gate opens on approach', false, 'Clubhouse utility room', 'Work 8am-5pm weekdays only; notify manager 48h ahead') })
  const d = deal({ key: 's3', cust: c, rep: EVAN === EVAN ? { id: EVAN } : P.marcus, source: 'referral', leadAt: at('2026-11-21', '10:00'), service: 'Pressure wash entrance, sidewalks and pool deck', lines: [L.pressureCommercial(18500, 0.18), L.extClean(6), L.pressureDriveway()], quote: 'accepted', sentAt: at('2026-11-24', '11:00'), decidedAt: at('2026-12-02', '16:00') })
  const job = sell(d, { rep: { id: EVAN }, saleDate: '2026-12-02', status: 'scheduled', scheduled: '2026-12-22', work: [{ trade: 'soft_wash_pressure_washing', title: 'Pressure washing - entrance monument, sidewalks, pool deck', status: 'scheduled', date: '2026-12-22', days: 1.5 }], category: 'commercial' })
  note({ key: 's3a', body: 'HOA rules: no work before 8am, park trailer at the clubhouse. Manager wants before/after photos for the board meeting.', at: at('2026-12-02', '16:30'), user: { id: EVAN }, jobId: job })
}
{
  // 4. In progress: sod + grading (started yesterday)
  const c = customer('s4', 'Frank and Dolores Reyes', 'residential', { created: at('2026-11-25', '10:00'), fields: yard(true, 5, null, true, 'Side yard', null) })
  const d = deal({ key: 's4', cust: c, rep: P.marcus, source: 'door_to_door', leadAt: at('2026-11-26', '10:00'), service: 'Back yard washed out - regrade and sod', lines: [L.rough(6), L.fill(4), L.sod(18), L.haul(3), L.sprinklerHeads(4)], quote: 'accepted', sentAt: at('2026-11-30', '15:00'), decidedAt: at('2026-12-04', '19:10') })
  const projectWork: WorkPlan[] = [
    { trade: 'tractor_land_work', title: 'Tractor / land work - rough grade and fill', status: 'completed', date: '2026-12-16' },
    { trade: 'landscaping', title: 'Landscaping - lay 18 pallets St. Augustine sod, reset sprinkler heads', status: 'in_progress', date: TODAY },
  ]
  const job = sell(d, { rep: P.marcus, saleDate: '2026-12-04', status: 'in_progress', scheduled: '2026-12-16', started: '2026-12-16', work: projectWork })
  note({ key: 's4a', body: 'Rough grade done. Two sprinkler heads raised to new grade, need 4 new heads after sod goes down. Dogs in back - keep gate shut.', at: at('2026-12-16', '16:05'), user: P.carlos, jobId: job })
  costs(job, '2026-12-16', [['Fill dirt (4 loads)', 'material', 260], ['Tractor and operator, day 1', 'labor', 520]])
}
{
  // 5. Done, not invoiced (commercial)
  const c = customer('s5', 'Lakeside Office Park', 'commercial', { created: at('2026-11-10', '10:00'), fields: yard(true, 10, null, false, 'Building B mechanical room', null) })
  const d = deal({ key: 's5', cust: c, rep: P.kayla, source: 'call_in', leadAt: at('2026-11-11', '10:00'), service: 'Parking garage and sidewalk pressure washing', lines: [L.pressureCommercial(26000, 0.16), L.extClean(8)], quote: 'accepted', sentAt: at('2026-11-14', '11:00'), decidedAt: at('2026-11-20', '15:00') })
  const job = sell(d, { rep: P.kayla, saleDate: '2026-11-20', status: 'complete', scheduled: '2026-12-15', started: '2026-12-15', completed: '2026-12-15', work: [{ trade: 'soft_wash_pressure_washing', title: 'Pressure washing - parking garage level 1 and sidewalks', status: 'completed', date: '2026-12-15' }], category: 'commercial' })
  costs(job, '2026-12-15', [['Surface cleaner rental + chemicals', 'material', 610], ['Crew labor (3 techs, 9 hrs)', 'labor', 1240]])
}
{
  // 6. Invoiced, not due yet: aeration + sprinkler tune-up
  const c = customer('s6', 'Gerald Watts', 'residential', { created: at('2026-11-15', '10:00'), fields: yard(true, 6, '3030', false, 'Garage', null) })
  const d = deal({ key: 's6', cust: c, rep: P.jordan, source: 'web', leadAt: at('2026-11-16', '10:00'), service: 'Aeration and sprinkler tune-up', lines: [L.aeration(), L.overseed(), L.irrigationInspect(), L.sprinklerRepair(1)], quote: 'accepted', sentAt: at('2026-11-18', '15:00'), decidedAt: at('2026-11-21', '11:00') })
  const job = sell(d, { rep: P.jordan, saleDate: '2026-11-21', status: 'complete', scheduled: '2026-12-03', started: '2026-12-03', completed: '2026-12-03', work: [{ trade: 'lawn_care', title: 'Lawn care - core aeration and overseed', status: 'completed', date: '2026-12-03' }, { trade: 'landscaping', title: 'Sprinkler tune-up, zone 4 head', status: 'completed', date: '2026-12-03' }] })
  costs(job, '2026-12-03', [['Rye seed, heads', 'material', 64], ['Crew labor', 'labor', 150]])
  jobInvoice(job, invLines(d), '2026-12-04', 15, [])
}
{
  // 7. Invoiced and overdue (~26 days): HOA leaf cleanup
  const c = customer('s7', 'Pine Hollow HOA', 'commercial', { created: at('2026-10-20', '10:00'), fields: yard(true, 12, null, false, 'Front entrance box', 'Blow clippings away from storm drains') })
  const d = deal({ key: 's7', cust: c, rep: { id: EVAN }, source: 'referral', leadAt: at('2026-10-21', '10:00'), service: 'Fall leaf cleanup common areas', lines: [L.leafCleanup(22), L.haul(6), L.hedge(8)], quote: 'accepted', sentAt: at('2026-10-24', '10:00'), decidedAt: at('2026-10-28', '10:00') })
  const job = sell(d, { rep: { id: EVAN }, saleDate: '2026-10-28', status: 'complete', scheduled: '2026-11-05', started: '2026-11-05', completed: '2026-11-05', work: [{ trade: 'clean_up', title: 'Clean-up - common area leaves and hedges', status: 'completed', date: '2026-11-05' }], category: 'commercial' })
  costs(job, '2026-11-05', [['Dump fees', 'material', 180], ['Crew labor (4 techs)', 'labor', 760]])
  jobInvoice(job, invLines(d), '2026-11-06', 15, [])
  note({ key: 's7a', body: 'Called the HOA manager about the open invoice - board approves payments at the Dec 20 meeting.', at: at('2026-12-10', '11:00'), user: P.dana, jobId: job, type: 'call', outcome: 'reached' })
}
{
  // 8. Invoiced long ago, half paid (~56 days overdue)
  const c = customer('s8', 'Bill Stanton', 'residential', { created: at('2026-09-20', '10:00'), fields: yard(false, null, null, true, null, null) })
  const d = deal({ key: 's8', cust: c, rep: P.jordan, source: 'door_to_door', leadAt: at('2026-09-22', '10:00'), service: 'House soft wash and driveway', lines: [L.softWashLarge(), L.roofSoftWash(), L.pressureDriveway()], quote: 'accepted', sentAt: at('2026-09-24', '10:00'), decidedAt: at('2026-09-27', '10:00') })
  const job = sell(d, { rep: P.jordan, saleDate: '2026-09-27', status: 'complete', scheduled: '2026-10-06', started: '2026-10-06', completed: '2026-10-06', work: [{ trade: 'soft_wash_pressure_washing', title: 'Soft wash house, soffits, driveway', status: 'completed', date: '2026-10-06' }] })
  costs(job, '2026-10-06', [['SH and surfactant', 'material', 62], ['Crew labor', 'labor', 210]])
  jobInvoice(job, invLines(d), '2026-10-07', 15, [{ day: '2026-10-20', amount: money(d.total / 2), method: 'check' }])
}
{
  // 9 + 10. Paid in full
  const c = customer('s9', 'Nancy Albright', 'residential', { created: at('2026-11-01', '10:00'), fields: yard(true, 4, null, false, 'Garage', null) })
  const d = deal({ key: 's9', cust: c, rep: P.kayla, source: 'referral', leadAt: at('2026-11-02', '10:00'), service: 'Front bed refresh', lines: [L.stdPlants(1), L.mulch(7), L.palm(2)], quote: 'accepted', sentAt: at('2026-11-04', '10:00'), decidedAt: at('2026-11-06', '10:00') })
  const job = sell(d, { rep: P.kayla, saleDate: '2026-11-06', status: 'collected', scheduled: '2026-11-19', started: '2026-11-19', completed: '2026-11-20', work: [{ trade: 'landscaping', title: 'Landscaping - front bed plants and mulch', status: 'completed', date: '2026-11-19', days: 2 }] })
  costs(job, '2026-11-20', [['Plants (nursery)', 'material', 285], ['Mulch', 'material', 140], ['Crew labor', 'labor', 330]])
  jobInvoice(job, invLines(d), '2026-11-21', 15, [{ day: '2026-11-24', amount: d.total, method: 'card' }])
  const c2 = customer('s10', 'Debra Collins', 'residential', { created: at('2026-11-12', '10:00'), fields: yard(false, null, '2580', false, null, null) })
  const d2 = deal({ key: 's10', cust: c2, rep: P.marcus, source: 'door_to_door', leadAt: at('2026-11-13', '10:00'), service: 'Soft wash before holidays', lines: [L.softWashSmall(), L.pressureDriveway()], quote: 'accepted', sentAt: at('2026-11-14', '10:00'), decidedAt: at('2026-11-15', '10:00') })
  const job2 = sell(d2, { rep: P.marcus, saleDate: '2026-11-15', status: 'collected', scheduled: '2026-12-01', started: '2026-12-01', completed: '2026-12-01', work: [{ trade: 'soft_wash_pressure_washing', title: 'Soft wash house and driveway', status: 'completed', date: '2026-12-01' }] })
  costs(job2, '2026-12-01', [['SH and surfactant', 'material', 38], ['Crew labor', 'labor', 120]])
  jobInvoice(job2, invLines(d2), '2026-12-01', 0, [{ day: '2026-12-02', amount: d2.total, method: 'card' }])
}

// Open quotes (opportunities) -------------------------------------------------------------------------------------------
{
  // Draft: mowing plan + fall cleanup (recurring line has no one-time amount; "Weekly mowing" template)
  const c = customer('o1', 'Kevin Brandt', 'residential', { created: at('2026-12-14', '10:00'), fields: yard(true, 5, null, true, 'Garage', null) })
  deal({ key: 'o1', cust: c, rep: P.jordan, source: 'web', leadAt: at('2026-12-14', '10:00'), service: 'Weekly mowing and a cleanup', lines: [{ name: 'Weekly mowing', unit: 'visit', qty: 1, price: 55, tpl: TPL_WEEKLY, planStart: '2027-01-04', planWeekday: 1 }, L.leafCleanup(4), L.hedge(3), L.haul(1)], quote: 'draft', notes: 'Wants mowing to start after New Year. Cleanup first.' })
  // Sent: Gold package
  const c2 = customer('o2', 'Patricia Moore', 'residential', { created: at('2026-12-08', '10:00'), fields: yard(true, 7, '1122', false, 'Garage', null) })
  deal({ key: 'o2', cust: c2, rep: P.marcus, source: 'referral', leadAt: at('2026-12-08', '10:00'), service: 'Full-service yard care package', lines: [{ name: 'Silver package', desc: 'Mowing, leaf removal, gutters, pressure washing, shrubs, beds and a spring mulch refresh - one flat monthly price', unit: 'month', qty: 1, price: SILVER_PRICE, tpl: TPL_SILVER, planStart: '2027-01-06', planWeekday: 3 }], quote: 'sent', sentAt: at('2026-12-12', '15:00') })
  // Viewed: exterior soft wash, Evan's 4-visit method ($/sq ft x weighting)
  const c3 = customer('o3', 'Brian Castillo', 'residential', { created: at('2026-12-09', '10:00'), fields: yard(false, null, null, true, null, null) })
  const sqft = 3200
  const rate = 0.35
  const annual = sqft * rate // 1,120.00
  const w = [0.3402, 0.378, 0.1409, 0.1409]
  const parts = w.map((x) => money(annual * x))
  parts[3] = money(annual - parts[0] - parts[1] - parts[2])
  const visits = ['Visit 1 - full house, soffits, driveway (spring)', 'Visit 2 - full house, gutters faces, patio (summer)', 'Visit 3 - touch-up north side and walks (fall)', 'Visit 4 - touch-up and entry (winter)']
  const d3 = deal({ key: 'o3', cust: c3, rep: P.kayla, source: 'web', leadAt: at('2026-12-09', '10:00'), service: 'Exterior wash program, 4 visits a year', lines: visits.map((v, i) => ({ name: `Exterior soft wash - ${v}`, desc: `${sqft.toLocaleString('en-US')} sq ft x $${rate.toFixed(2)}/sq ft x ${(w[i] * 100).toFixed(2)}%`, unit: 'visit', qty: 1, price: parts[i], sqft })), quote: 'viewed', sentAt: at('2026-12-11', '16:00'), viewedAt: at('2026-12-15', '19:42') })
  note({ key: 'o3a', body: `Quote built with Evan's 4-visit method: ${sqft} sq ft x $${rate}/sq ft = $${annual.toFixed(2)} a year, split 34.02% / 37.8% / 14.09% / 14.09%. Cost check: labor 16.5 hrs x $22 = $363, supplies $140, total $503 -> profit $617 (55%).`, at: at('2026-12-11', '15:55'), user: P.kayla, oppId: d3.oppId, customerId: c3.id })
  // Sent: hardscape + grading (commercial)
  const c4 = customer('o4', 'Riverside Dental', 'commercial', { created: at('2026-12-01', '10:00'), fields: yard(true, 8, null, false, 'Back of building', null) })
  deal({ key: 'o4', cust: c4, rep: { id: EVAN }, source: 'call_in', leadAt: at('2026-12-01', '10:00'), service: 'Patio for staff break area and regrade drainage', lines: [L.pavers(540), L.retainingWall(48), L.rough(6), L.final(3), L.haul(5), L.fill(6)], quote: 'sent', sentAt: at('2026-12-09', '14:00'), notes: 'Large job - may need a county permit for the wall over 4 ft. Check before scheduling.' })
  // Sent: interior move-out cleaning
  const c5 = customer('o5', 'Jenna Fields', 'residential', { created: at('2026-12-12', '10:00') })
  deal({ key: 'o5', cust: c5, rep: P.jordan, source: 'web', leadAt: at('2026-12-12', '10:00'), service: 'Move-out cleaning for rental house', lines: [L.moveOut(1850), L.windowsInterior()], quote: 'sent', sentAt: at('2026-12-14', '17:00') })
  // Lost in December (win rate)
  const c6 = customer('o6', 'Chris Yates', 'residential', { created: at('2026-12-02', '10:00') })
  deal({ key: 'o6', cust: c6, rep: P.jordan, source: 'web', leadAt: at('2026-12-02', '10:00'), service: 'Paver walkway', lines: [L.pavers(180)], quote: 'declined', sentAt: at('2026-12-04', '10:00'), decidedAt: at('2026-12-11', '10:00'), declinedReason: 'Price too high' })
}

// Leads with no quote -----------------------------------------------------------------------------------------------------
function rawLead(key: string, o: { name: string; source: string; rep: { id: string }; at: string; service: string; status?: string; disposition?: string; withContact?: string; notes?: string }) {
  const c = pick(CITIES)
  const street = `${between(12, 4980)} ${pick(STREETS)}`
  const id = uid(`rawlead:${key}`)
  const door = o.source === 'door_to_door'
  const phone = door ? null : nextPhone()
  const email = door ? null : `${o.name.toLowerCase().replace(/[^a-z]+/g, '.')}@example.com`
  const addr = `${street}, ${c.city}, FL ${c.zip}`
  const lat = Number((c.lat + (rnd() - 0.5) * 0.06).toFixed(6))
  const lng = Number((c.lng + (rnd() - 0.5) * 0.06).toFixed(6))
  call('rawlead', { k: key, name: o.name, src: o.source, rep: o.rep.id, at: o.at, svc: o.service, status: o.status ?? null, disp: o.disposition ?? null, phone, email, addr, lat, lng, notes: o.notes ?? null })
  add('leads', { id, org_id: ORG, status: o.status ?? 'new', source: o.source, channel: o.source === 'web' ? 'inbound' : null, homeowner_name: o.name, phone, email, address_text: addr, lat, lng, service_requested: o.service, owner_user_id: o.rep.id, canvass_disposition: o.disposition ?? null, category: 'residential', notes: o.notes ?? null, raw_payload: { sample: true }, created_at: o.at })
  if (o.withContact) note({ key: `rl:${key}`, body: o.withContact, at: addHours(o.at, 3), user: o.rep, leadId: id, type: 'call', outcome: 'reached' })
  return id
}
function addHours(iso: string, h: number) {
  return new Date(Date.parse(iso) + h * 3600_000).toISOString()
}
rawLead('l1', { name: 'Ashley Turner', source: 'web', rep: P.marcus, at: at('2026-12-15', '08:40'), service: 'Weekly mowing quote, half-acre lot', status: 'contacted', withContact: 'Called - wants a quote for weekly mowing plus edging. Walk the lot Friday.' })
rawLead('l2', { name: 'Mike and Erin Daly', source: 'referral', rep: P.kayla, at: at('2026-12-14', '13:10'), service: 'Sprinkler system not working, zones 1 and 4 dead', status: 'contacted', withContact: 'Spoke with Erin - controller shows a fault on zones 1 and 4. Booked an irrigation inspection.' })
rawLead('l3', { name: 'Carol Jennings', source: 'web', rep: P.jordan, at: at('2026-12-11', '19:25'), service: 'Pressure wash driveway and pool deck' })
rawLead('l4', { name: 'Westwood Community Church', source: 'call_in', rep: { id: EVAN }, at: at('2026-12-10', '10:00'), service: 'Mowing for church grounds, 3 acres, bid for 2027', status: 'contacted', withContact: 'Facilities committee wants a bid by Jan 10. Includes bush hog on back field.' })
rawLead('l5', { name: 'Stephanie Rowe', source: 'web', rep: P.kayla, at: at('2026-12-12', '07:55'), service: 'Palm trimming (5 palms) and hedge trimming' })
// Canvassing (doors): pins and knocks for the three reps over the last 3 weeks
const DISPOSITIONS = ['not_home', 'not_home', 'not_interested', 'go_back', 'not_home', 'hot_lead', 'not_interested', 'renter']
const knockPlan: Array<[Person, number]> = [[P.marcus, 26], [P.jordan, 20], [P.kayla, 12]]
for (const [rep, pins] of knockPlan) {
  for (let i = 0; i < pins; i++) {
    const day = addDaysYmd(TODAY, -between(1, 20))
    const t = at(day, hm(between(15, 19), between(0, 59)))
    const disp = rep.key === 'marcus' && i < 4 ? 'hot_lead' : pick(DISPOSITIONS)
    const name = disp === 'hot_lead' || disp === 'go_back' ? `${pick(FIRST)} ${pick(LAST)}` : 'Homeowner'
    const leadId = rawLead(`door:${rep.key}:${i}`, { name, source: 'door_to_door', rep, at: t, service: disp === 'hot_lead' ? pick(['Wants soft wash quote', 'Interested in weekly mowing', 'Sprinkler heads broken, wants inspection', 'Asked about mulch and pine straw']) : 'Canvass', disposition: disp, notes: disp === 'hot_lead' ? 'Met at the door - wants a call back' : undefined })
    call('knock', { k: `${rep.key}:${i}:1`, lead: `door:${rep.key}:${i}`, user: rep.id, disp, at: t })
    add('canvass_knocks', { id: uid(`knock:${rep.key}:${i}:1`), org_id: ORG, lead_id: leadId, user_id: rep.id, disposition: disp, source: 'door_to_door', created_at: t, received_at: t })
    if (disp === 'not_home' && rnd() < 0.5) {
      const t2 = at(addDaysYmd(day, between(1, 3) > 0 ? between(2, 4) : 2), hm(between(16, 19), between(0, 59)))
      if (t2 < at(TODAY, '09:00')) {
        const d2 = pick(['not_home', 'go_back', 'not_interested'])
        call('knock', { k: `${rep.key}:${i}:2`, lead: `door:${rep.key}:${i}`, user: rep.id, disp: d2, at: t2 })
        add('canvass_knocks', { id: uid(`knock:${rep.key}:${i}:2`), org_id: ORG, lead_id: leadId, user_id: rep.id, disposition: d2, source: 'door_to_door', created_at: t2, received_at: t2 })
      }
    }
  }
}

// Customer notes so the notes rail is not empty
note({ key: 'c1', body: 'Prefers texts over calls. Dog (lab) is friendly but will try to get out - close the side gate.', at: at('2026-11-02', '10:00'), user: P.dana, customerId: custs.get('r1')!.id })
note({ key: 'c2', body: 'Asked about adding pine straw in the spring. Follow up in February.', at: at('2026-12-01', '11:00'), user: P.marcus, customerId: custs.get('r7')!.id })
note({ key: 'c3', body: 'Upgrade to Gold talked about at last visit - send the Gold vs Bronze comparison.', at: at('2026-12-09', '14:00'), user: P.kayla, customerId: custs.get('p2')!.id })
note({ key: 'c4', body: 'Builder super for Wesley Park is Ray (call before final cleans). PO numbers are optional for D.R. Horton.', at: at('2026-12-01', '09:00'), user: P.dana, customerId: DR_HORTON })

// ---------------------------------------------------------------------------------------------------------------------
// Plan visits (history + this week + next) and plan billing
// ---------------------------------------------------------------------------------------------------------------------
type Visit = { id: string; plan: PlanRow; day: string; status: 'completed' | 'skipped' | 'scheduled'; price: number | null; scheduledDate: string }
const visits: Visit[] = []
const moves: Row[] = []
let stop = 0
for (const pr of planRows) {
  const sched = { status: 'active' as const, start_date: pr.spec.start, end_date: null, paused_until: null, seasons: pr.spec.seasons, preferred_weekday: pr.spec.weekday, included_services: pr.spec.included ?? null }
  const days = planVisitDates(sched, pr.spec.start, HORIZON)
  for (const day of days) {
    const id = uid(`visit:${pr.spec.key}:${day}`)
    const past = day < TODAY
    const isToday = day === TODAY
    let status: Visit['status'] = past ? 'completed' : 'scheduled'
    if (past && rnd() < 0.05) status = 'skipped'
    if (isToday && rnd() < 0.5) status = 'completed'
    let scheduledDate = day
    // Monday's rain: two Mon 12-14 visits were rolled to Tue 12-15 (done); one Wed 12-16 visit rolled to Fri 12-18.
    const price = pr.spec.basis === 'per_visit' ? pr.spec.price : null
    const v: Visit = { id, plan: pr, day, status, price, scheduledDate }
    if (day === '2026-12-14' && (pr.spec.key === 'r1' || pr.spec.key === 'r6')) {
      v.scheduledDate = '2026-12-15'
      moves.push({ wo: `visit:${pr.spec.key}:${day}`, from: '2026-12-14', to: '2026-12-15', reason: 'weather', at: at('2026-12-14', '07:10') })
      add('work_order_moves', { id: uid(`move:visit:${pr.spec.key}:${day}`), org_id: ORG, work_order_id: id, from_date: '2026-12-14', to_date: '2026-12-15', reason: 'weather', kind: 'roll', moved_by: P.dana.id, moved_at: at('2026-12-14', '07:10') })
    }
    if (day === '2026-12-16' && pr.spec.key === 'r3') {
      v.scheduledDate = '2026-12-18'
      v.status = 'scheduled'
      moves.push({ wo: `visit:${pr.spec.key}:${day}`, from: '2026-12-16', to: '2026-12-18', reason: 'other', at: at('2026-12-16', '15:40') })
      add('work_order_moves', { id: uid(`move:visit:${pr.spec.key}:${day}`), org_id: ORG, work_order_id: id, from_date: '2026-12-16', to_date: '2026-12-18', reason: 'other', kind: 'roll', moved_by: P.dana.id, moved_at: at('2026-12-16', '15:40') })
    }
    visits.push(v)
  }
}
// Insert visits before the moves that reference them: work_order_moves rows were queued above, so re-order tables below.
const visitCalls = new Map<string, unknown[][]>()
for (const v of visits) {
  stop = (stop % 14) + 1
  const pr = v.plan
  const doneHm = v.scheduledDate === TODAY ? hm(7, between(5, 55)) : hm(between(8, 15), between(0, 59)) // today's done visits finished before the 9am apply
  if (!visitCalls.has(pr.spec.key)) visitCalls.set(pr.spec.key, [])
  visitCalls.get(pr.spec.key)!.push([v.day, v.status === 'completed' ? 'c' : v.status === 'skipped' ? 'k' : 's', v.scheduledDate !== v.day ? v.scheduledDate : null, doneHm, stop])
  add('work_orders', {
    id: v.id, org_id: ORG, work_order_number: 'pending', work_order_type: 'service_visit', visit_step: 'service', status: v.status, priority: 'normal', service_plan_id: pr.id, service_planned_date: v.day, scheduled_date: v.scheduledDate,
    customer_id: pr.cust.id, property_id: pr.propId, trade: 'lawn_care', assigned_sub_id: pr.crew, title: pr.name, address: pr.propId === pr.cust.propId ? pr.cust.addr : null, created_by: P.dana.id, created_at: at(addDaysYmd(v.day, -40 > 0 ? -40 : -30) < pr.spec.start ? pr.spec.start : addDaysYmd(v.day, -30), '06:00'),
    completed_at: v.status === 'completed' ? at(v.scheduledDate, doneHm) : null, completed_by: v.status === 'completed' ? P.carlos.id : null,
    skip_reason: v.status === 'skipped' ? 'rain' : null, skipped_at: v.status === 'skipped' ? at(v.day, '07:00') : null, stop_order: stop, billable_to_customer: false, materials: [], before_photos: [], after_photos: [],
  })
  add('service_visit_charges', { work_order_id: v.id, org_id: ORG, price: v.price, taxable: false })
}
for (const [planKey, D] of Array.from(visitCalls)) call('visits', { p: planKey, D })
for (const m of moves) call('move', m)
// Billing: one invoice per customer per month through November; December is left for Ready to bill.
let invPlanN = 0
const byPlanMonth = new Map<string, Visit[]>()
for (const v of visits) {
  if (v.day >= '2026-12-01') continue
  const k = `${v.plan.id}|${firstOfMonth(v.day)}`
  if (!byPlanMonth.has(k)) byPlanMonth.set(k, [])
  byPlanMonth.get(k)!.push(v)
}
for (const [k, vs] of Array.from(byPlanMonth)) {
  const [planId, month] = k.split('|')
  const pr = planRows.find((p) => p.id === planId)!
  const done = vs.filter((v) => v.status === 'completed')
  const items: Array<{ desc: string; qty: number; cents: number; wo: string | null; day: string | null; month: string | null; unit: string }> = []
  if (pr.spec.basis === 'per_visit') {
    for (const v of done) items.push({ desc: `${pr.name} - ${v.day}`, qty: 1, cents: cents(pr.spec.price), wo: v.id, day: v.day, month: null, unit: 'visit' })
  } else {
    if (!vs.some((v) => v.status === 'completed' || v.status === 'skipped') && !pr.spec.included) continue
    items.push({ desc: `${pr.name} - ${month.slice(0, 7)}`, qty: 1, cents: cents(pr.spec.price), wo: null, day: null, month, unit: 'month' })
    for (const v of done) items.push({ desc: `${pr.name} visit - ${v.day} (included)`, qty: 1, cents: 0, wo: v.id, day: v.day, month: null, unit: 'visit' })
  }
  if (!items.length) continue
  invPlanN += 1
  const issued = addDaysYmd(nextMonthFirst(month), between(0, 2))
  const total = items.reduce((s, i) => s + i.cents * i.qty, 0)
  const invId = uid(`planinv:${k}`)
  const novUnpaid = month === '2026-11-01' && (pr.spec.key === 'r2' || pr.spec.key === 'r7')
  const late = rnd() < 0.12
  // The REAL builder (D.R. Horton) never carries an open sample invoice: nothing overdue on a real customer, no reminder possible.
  const realCustomer = pr.cust.id === DR_HORTON
  let payDay = addDaysYmd(issued, late ? between(32, 50) : between(3, 20))
  if (realCustomer && payDay > '2026-12-15') payDay = '2026-12-15'
  const paid = realCustomer || (!novUnpaid && payDay <= '2026-12-16')
  const method = pick(['card', 'ach', 'check'])
  call('pinv', { p: pr.spec.key, m: month, iss: issued, pay: paid ? payDay : null, method })
  add('job_invoices', { id: invId, job_id: null, org_id: ORG, customer_id: pr.cust.id, property_id: pr.propId, invoice_number: null, status: paid ? 'paid' : 'sent', invoice_kind: 'service', issued_at: issued, due_at: addDaysYmd(issued, 15), sent_at: at(issued, '16:00'), subtotal_cents: total, total_cents: total, taxable_subtotal_cents: 0, tax_cents: 0, tax_lines: [], sync_status: 'skipped', internal_note: SAMPLE_NOTE, created_by: P.dana.id, created_at: at(issued, '15:00') })
  items.forEach((it, i) => add('job_invoice_items', { id: uid(`planinvi:${k}:${i}`), invoice_id: invId, description: it.desc, qty: it.qty, unit_price_cents: it.cents, line_total_cents: it.cents * it.qty, sort_order: i, taxable: false, work_order_id: it.wo, service_date: it.day, service_plan_id: pr.id, billing_month: it.month, unit: it.unit, created_at: at(issued, '15:00') }))
  if (paid) {
    const payId = uid(`planpay:${k}`)
    add('job_payments', { id: payId, job_id: null, org_id: ORG, customer_id: pr.cust.id, paid_at: payDay, amount_cents: total, payment_type: 'payment', method, payer: pr.cust.category === 'new_build' ? 'builder' : 'homeowner', funding_status: 'cleared', idempotency_key: `sample:${payId}`, note: SAMPLE_NOTE, sync_status: 'skipped', created_by: P.dana.id, created_at: at(payDay, '12:00') })
    add('invoice_payments', { id: uid(`planip:${k}`), invoice_id: invId, job_payment_id: payId, applied_cents: total, created_by: P.dana.id, created_at: at(payDay, '12:00') })
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Emit
// ---------------------------------------------------------------------------------------------------------------------
// Parent-first insert order; work_order_moves after work_orders, payments before invoice_payments, etc.
const ORDER = ['auth.users', 'users', 'sub_contractors', 'crew_members', 'custom_field_definitions', 'service_plan_templates', 'customers', 'properties', 'leads', 'opportunities', 'proposals', 'proposal_line_items', 'order_form_contracts', 'projects', 'production_jobs', 'service_plans', 'work_orders', 'service_visit_charges', 'work_order_moves', 'job_cost_lines', 'job_invoices', 'job_invoice_items', 'job_payments', 'invoice_payments', 'activities', 'canvass_knocks']
for (const t of Array.from(tables.keys())) if (!ORDER.includes(t)) throw new Error(`table ${t} missing from ORDER`)
// Remove placeholder numbers: the database triggers assign job / work order / invoice numbers.
for (const r of tables.get('production_jobs') ?? []) delete r.job_number
for (const r of tables.get('work_orders') ?? []) delete r.work_order_number
for (const r of tables.get('job_invoices') ?? []) delete r.invoice_number

// Safety asserts on what leaves the building
const all = Array.from(tables.entries())
for (const [t, rows] of all) {
  for (const r of rows) {
    for (const [k, v] of Object.entries(r)) {
      if (typeof v !== 'string') continue
      if (/email/.test(k) && v.includes('@') && !v.endsWith('@example.com')) throw new Error(`${t}.${k} not example.com: ${v}`)
      if (k === 'phone' && !/^\(850\) 555-01\d\d$/.test(v)) throw new Error(`${t}.phone not 555-01xx: ${v}`)
    }
    if ('org_id' in r && r.org_id !== ORG) throw new Error(`${t} row in another org`)
  }
}
const ids = new Set<string>()
for (const [t, rows] of all) for (const r of rows) {
  const key = String(t === 'service_visit_charges' ? r.work_order_id : r.id)
  if (ids.has(`${t}:${key}`)) throw new Error(`duplicate ${t} ${key}`)
  ids.add(`${t}:${key}`)
}

const real = {
  silver: { id: TPL_SILVER, name: 'Sample – Silver', price: SILVER_PRICE, services: SILVER_SERVICES,
    description: `Sample package — edit or delete. Monthly price $${SILVER_PRICE} is a placeholder between Bronze and Gold: confirm or change it.` },
  items: Object.values(REAL_ITEMS),
}
// No real person may be a sample plan's seller (recurring commission reads service_plans.sold_by_user_id).
for (const [kind, a] of calls) if (kind === 'plan' && !String(a.sold).startsWith('k:user:')) throw new Error(`plan ${a.k} sold by a real user`)
// No open invoice on the REAL builder.
const recipe = { lines: LD, calls, real, expect: Object.fromEntries(ORDER.filter((t) => tables.has(t)).map((t) => [t, tables.get(t)!.length])) }
const json = JSON.stringify(recipe)
if (json.includes('$DATA$')) throw new Error('recipe contains the dollar-quote tag')
const dataset = ORDER.filter((t) => tables.has(t)).map((t) => ({ t, rows: tables.get(t)! }))
const counts = dataset.map((d) => `${d.t}=${d.rows.length}`).join(', ')
const template = readFileSync(join(__dirname, 'functions.sql'), 'utf8').replace('/*__EXPANDERS__*/', () => readFileSync(join(__dirname, 'expand.sql'), 'utf8'))
const sql = template.replace('/*__COUNTS__*/', counts).replace('/*__RECIPE__*/', () => `$DATA$${json}$DATA$`)
writeFileSync(join(__dirname, '../../supabase/data-fixes/2026-12-17_precision_sample_data.sql'), sql)
console.log(`rows: ${dataset.reduce((s, d) => s + d.rows.length, 0)}; bytes: ${sql.length}`)
console.log(counts)
console.log(`historical deals: ${histN}; plan invoices: ${invPlanN}; quotes: ${quoteN}; visits: ${visits.length}`)
// Summary for the plan table (stdout only)
writeFileSync('/tmp/precision-samples-summary.json', JSON.stringify({
  jobs: (tables.get('production_jobs') ?? []).map((j) => ({ id: j.id, cust: j.customer_id, status: j.status, sale: j.sale_amount, sale_date: j.sale_date, sched: j.scheduled_date, done: j.completed_at, rep: j.salesperson_id, lot: j.lot_property_id })),
  invoices: (tables.get('job_invoices') ?? []).map((i) => ({ job: i.job_id, cust: i.customer_id, status: i.status, total: i.total_cents, issued: i.issued_at, due: i.due_at, kind: i.invoice_kind })),
  payments: (tables.get('job_payments') ?? []).map((p) => ({ job: p.job_id, amount: p.amount_cents, at: p.paid_at })),
  costs: (tables.get('job_cost_lines') ?? []).map((c) => ({ job: c.job_id, amount: c.amount })),
  customers: (tables.get('customers') ?? []).map((c) => ({ id: c.id, name: c.name, cat: c.category })),
  opps: (tables.get('opportunities') ?? []).map((o) => ({ id: o.id, cust: o.customer_id, status: o.status, owner: o.owner_user_id })),
  proposals: (tables.get('proposals') ?? []).map((p) => ({ opp: p.opportunity_id, status: p.status, total: p.total, sent: p.sent_at, num: p.proposal_number })),
  visits: visits.map((v) => ({ plan: v.plan.spec.key, day: v.day, sched: v.scheduledDate, status: v.status })),
  users: people.map((p) => ({ id: p.id, name: p.name, role: p.role })),
}))
void weekdayOfYmd

// ---------------------------------------------------------------------------------------------------------------------
// Smoke subset (SMOKE=1): a connected slice of the dataset (every table, a few rows each) for a rolled-back rehearsal over a
// size-limited SQL door. Writes /tmp/precision-samples-smoke.sql: the functions + the slice + a DO block that runs preview and
// dry_run and then RAISES with the output, so the whole transaction (including the CREATE FUNCTIONs) rolls back.
// ---------------------------------------------------------------------------------------------------------------------
if (process.env.SMOKE) {
  const custKeys = new Set(['r1', 'p1', 's6', 'o3', 'builder:gulf'])
  const custIds = new Set(Array.from(custKeys).map((k) => uid(`cust:${k}`)))
  const dealKeys = new Set(['s6', 'o3'])
  const jobKeysKeep = new Set(['job:s6', 'job:lot:heron:12', 'job:lot:magnolia:1'])
  const keep = (c: [string, Row]): boolean => {
    const [kind, a] = c
    switch (kind) {
      case 'user': case 'crew': case 'crewm': case 'cfdef': case 'tpl': return true
      case 'cust': return custKeys.has(String(a.k))
      case 'lotprop': return (a.dev === 'Heron Pointe' && a.lot === '12') || (a.dev === 'Magnolia Bluff' && a.lot === '1')
      case 'deal': case 'sell': return dealKeys.has(String(a.k))
      case 'lotjob': return a.k === 'heron:12' || a.k === 'magnolia:1'
      case 'cost': case 'jinv': return jobKeysKeep.has(String(a.j))
      case 'note': return a.k === 'o3a'
      case 'planopp': case 'plan': return a.k === 'r1' || a.k === 'p1'
      case 'visits': return a.p === 'r1' || a.p === 'p1'
      case 'move': return String(a.wo).startsWith('visit:r1:')
      case 'pinv': return (a.p === 'r1' || a.p === 'p1') && a.m === '2026-11-01'
      case 'rawlead': return a.k === 'door:marcus:0' || a.k === 'l2'
      case 'knock': return String(a.lead) === 'door:marcus:0'
      default: return false
    }
  }
  const sc = calls.filter(keep).map(([k, a]) => {
    if (k === 'visits') return [k, { ...a, D: (a.D as unknown[][]).filter((d) => String(d[0]) >= '2026-11-01' && String(d[0]) <= '2026-12-24') }] as [string, Row]
    return [k, a] as [string, Row]
  })
  void custIds
  const smokeRecipe = { lines: LD, calls: sc, real, expect: { note: 'smoke slice' } }
  const fns = readFileSync(join(__dirname, 'functions.sql'), 'utf8').replace('/*__EXPANDERS__*/', () => readFileSync(join(__dirname, 'expand.sql'), 'utf8')).replace('/*__COUNTS__*/', 'smoke').replace('/*__RECIPE__*/', () => `$DATA$${JSON.stringify(smokeRecipe)}$DATA$`)
  const run = `
DO $smoke$
DECLARE out text := ''; r record; v_left bigint;
BEGIN
  FOR r IN SELECT * FROM release_backups.precision_samples('preview') WHERE section <> 'would insert' LOOP out := out || E'\\n' || concat_ws(' | ', r.section, r.item, r.n, r.detail); END LOOP;
  FOR r IN SELECT * FROM release_backups.precision_samples('dry_run') LOOP out := out || E'\\n' || concat_ws(' | ', r.section, r.item, r.n, r.detail); END LOOP;
  FOR r IN SELECT * FROM release_backups.precision_samples('apply') LOOP out := out || E'\\n' || concat_ws(' | ', r.section, r.item, r.n); END LOOP;
  FOR r IN SELECT * FROM release_backups.undo_precision_samples('preview') WHERE section <> 'manifest' LOOP out := out || E'\\n' || concat_ws(' | ', 'UNDO PREVIEW', r.section, r.item, r.n, r.detail); END LOOP;
  FOR r IN SELECT * FROM release_backups.undo_precision_samples('apply') LOOP out := out || E'\\n' || concat_ws(' | ', 'UNDO', r.section, r.item, r.n); END LOOP;
  SELECT count(*) INTO v_left FROM public.customers c WHERE c.id = ANY (ARRAY[${Array.from(custIds).map((i) => `'${i}'::uuid`).join(',')}]);
  out := out || E'\\nleft after undo (customers): ' || v_left;
  RAISE EXCEPTION 'SMOKE OUTPUT (everything rolled back):%', out;
END $smoke$;`
  writeFileSync('/tmp/precision-samples-smoke.sql', fns + run)
  console.log('smoke calls', sc.length, 'bytes', (fns + run).length)
}
