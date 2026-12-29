/**
 * Service plans + visits — database side (server only, service-role client through orgDb). THE one writer of
 * `service_plans` and of service-visit `work_orders` rows (`work_order_type = 'service_visit'`). Rules live in
 * lib/service-plans.ts. Callers check who may act first (lib/service-plans-access.ts); crons check the company's
 * `servicePlans` feature switch.
 *
 * Visits are created lazily by ONE generator, `ensureServiceVisits` (the pattern of `ensureCheckups`): it fills today
 * through VISIT_HORIZON_DAYS ahead, is idempotent on (org_id, service_plan_id, service_planned_date) and runs on the
 * morning cron, on Visits page loads and after every plan save. History (done / skipped / cancelled visits, and any
 * visit today or earlier) is never rewritten.
 */
import { createHash } from 'crypto'
import { setCustomerCategory } from '@/lib/categories-db'
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { loadOrgTrades } from '@/lib/org-trades'
import { describeChange, diffFields, sameValue, type FieldChange } from '@/lib/change-log'
import {
  EMPTY_PRICING,
  HOURLY_BILLING_BASIS,
  PLAN_FIELD_LABELS,
  SERVICE_PLAN_COLUMNS,
  SERVICE_STEP,
  SERVICE_VISIT_TYPE,
  TEMPLATE_COLUMNS,
  TEMPLATE_FIELD_LABELS,
  addDaysYmd,
  cleanOneOffVisit,
  cleanPlanInput,
  cleanPricingInputs,
  cleanTemplateInput,
  crewAfterEdit,
  describeVisitEffect,
  followUpVisitFields,
  isOneOffPlan,
  isYmd,
  oneOffPlanBody,
  priceScheduleFor,
  planVisitDates,
  previewVisitEffect,
  readPricing,
  readSteps,
  regenerationPlan,
  resolvePlanPricing,
  seasonLabel,
  stepResultKeys,
  visitHorizon,
  visitNeedsRefresh,
  visitPatch,
  visitPrice,
  propertyAddressKey,
  ymdInZone,
  type BulkShift,
  type ExistingVisit,
  type PlanStatusChange,
  type Season,
  type ServicePlan,
  type ServicePlanInput,
  type ServicePlanTemplate,
  type TemplateInput,
  type StepResultOption,
  type PreviewVisitFields,
  type VisitAction,
  type VisitEffect,
} from '@/lib/service-plans'
import type { Development } from '@/lib/developments-db'
import { loadPhotoUrls } from '@/lib/entity-photo'
import { isChangedMeanwhile } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { loadWorkOrderRollCounts, recordWorkOrderMoves } from '@/lib/work-order-moves-db'
import { loadEquipmentNames, loadPlanEquipment, machinesRefusal, savePlanEquipment } from '@/lib/truck-sheet-db'
import { cleanEquipmentIds, sameIds } from '@/lib/truck-sheet'
import type { MoveKind, RollReason } from '@/lib/work-order-rolls'
import { emergencyReady, loadVisitTimes } from '@/lib/visit-window-db'
import { EMERGENCY_NOT_READY, NO_VISIT_TIME, asksForVisitTime, cleanVisitTime, sameVisitTime, visitTimeHistoryText, type VisitTime } from '@/lib/visit-window'
import { upsertCustomer } from '@/lib/customers'
import { createProperty, loadCustomerProperties } from '@/lib/properties-db'
import { cleanPropertyInput } from '@/lib/properties'
import { loadLotsByProperty } from '@/lib/lot-jobs-queue'
import { DEFAULT_TERM_MONTHS, pausePeriodsFromChanges, readIncludedServices, refreshCurrentIncluded, servicesDueOn, termEndDate, type IncludedService, type PausePeriod } from '@/lib/service-packages'
import { readChecklist, readServiceLines, visitChecklist, type ChecklistItem } from '@/lib/visit-checklist'
import { VISIT_SCOPE_COLS, filterVisitsToScope, seesEveryRecord, type CategoryScope, type VisitScopeRow } from '@/lib/category-scope'

const PAGE = 1000
/** Ids per `in (…)` request: keeps PostgREST URLs short however many visits a screen shows. */
const ID_CHUNK = 200

/** "That table / column is not there yet" — migration 202611110030 not applied. */
export function isServicePlansNotReadyError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false
  const msg = String(error.message ?? '')
  return (
    error.code === '42P01' ||
    error.code === 'PGRST205' ||
    error.code === '42703' ||
    error.code === 'PGRST204' ||
    (/(service_plans?|service_planned_date|service_visit_charges|skip_reason|crew_day_links|service_plan_save|service_plan_add_visits)/.test(msg) &&
      /does not exist|could not find/i.test(msg))
  )
}

/** "The package columns are not there yet" — migration 202612050010 not applied (packages only; ordinary plans never touch them). */
export function isPackagesNotReadyError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false
  return error.code === '42703' || error.code === 'PGRST204' || /(included_services|term_months)/.test(String(error.message ?? ''))
}
export const PACKAGES_NOT_READY = 'Packages turn on once the database update for them is applied.'

/**
 * Package services per plan, read apart from the plan columns. FAILS CLOSED: before the migration (column missing) every plan
 * simply has none (empty map); any OTHER read error returns null, never an empty map — treating "could not read" as "no
 * services" would regenerate a package's visits as nothing.
 */
export async function loadPlanIncluded(admin: SupabaseClient, orgId: string, ids: string[]): Promise<{ lists: Map<string, IncludedService[]>; bad: Set<string> } | null> {
  const lists = new Map<string, IncludedService[]>()
  const bad = new Set<string>()
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const { data, error } = await orgDb(admin, orgId).from('service_plans').select('id, included_services').in('id', ids.slice(i, i + ID_CHUNK))
    if (error) {
      if (isPackagesNotReadyError(error)) return { lists: new Map(), bad: new Set() }
      console.error('[service-plans] included services load failed', error)
      return null
    }
    for (const r of (data ?? []) as Array<{ id: string; included_services: unknown }>) {
      const list = readIncludedServices(r.included_services)
      // A stored list that fails the rule is unreadable (flagged below), never "no services".
      if (list === null) bad.add(r.id)
      else if (list.length) lists.set(r.id, list)
    }
  }
  return { lists, bad }
}

/** A template's stored list: it is written only through the strict editor rule, so one that fails it is corrupt — loud, never "no services". */
function includedOrThrow(raw: unknown): IncludedService[] {
  const list = readIncludedServices(raw)
  if (list === null) throw new Error('A package template has an unreadable services list')
  return list
}

async function attachIncluded(admin: SupabaseClient, orgId: string, plans: ServicePlan[]): Promise<void> {
  if (plans.length === 0) return
  const got = await loadPlanIncluded(admin, orgId, plans.map((p) => p.id))
  for (const p of plans) {
    p.included_services = got?.lists.get(p.id) ?? []
    // Could not read (or stored invalid): the plan is flagged, never treated as an ordinary plan (the generator skips it, edits and "done" refuse).
    if (!got || got.bad.has(p.id)) p.included_unreadable = true
  }
}

/**
 * Where each package plan's term ends (`service_plans.term_end_date`, migration 202612050040), read apart from the plan columns.
 * Display only (the portal's "month to month since"): a missing column or a failed read = none known, never an error. Billing and
 * visits never read it (a package continues after its term).
 */
export async function loadPlanTermEnds(admin: SupabaseClient, orgId: string, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const { data, error } = await orgDb(admin, orgId).from('service_plans').select('id, term_end_date').in('id', ids.slice(i, i + ID_CHUNK))
    if (error) return new Map()
    for (const r of (data ?? []) as Array<{ id: string; term_end_date: string | null }>) if (typeof r.term_end_date === 'string' && isYmd(r.term_end_date)) out.set(r.id, r.term_end_date)
  }
  return out
}

export const INCLUDED_UNREADABLE = 'Could not read this plan’s included services — try again in a moment.'
/** Office Done on an unassigned door soft wash: who did it must be picked (the 409 the Visits board answers with a crew picker). */
export const PICK_CREW_FOR_DONE = 'Pick who did this soft wash before marking it done.'

/** Is the packages migration applied? (a probe; only asked when someone tries to save a package). */
export async function packagesReady(admin: SupabaseClient, orgId: string): Promise<boolean> {
  const a = await orgDb(admin, orgId).from('service_plans').select('included_services').limit(1)
  if (a.error) return false
  const b = await orgDb(admin, orgId).from('service_plan_templates').select('included_services, term_months').limit(1)
  return !b.error
}

export const SERVICE_PLANS_NOT_READY = 'Service plans turn on once the database update for them is applied.'

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

export function planFromRow(r: Record<string, unknown>): ServicePlan {
  const inputs = cleanPricingInputs(r.pricing_inputs ?? {})
  return {
    id: String(r.id),
    org_id: String(r.org_id),
    customer_id: String(r.customer_id),
    property_id: String(r.property_id),
    template_id: (r.template_id as string | null) ?? null,
    template_version: num(r.template_version),
    trade: String(r.trade),
    name: String(r.name ?? ''),
    description: (r.description as string | null) ?? null,
    service_lines: readServiceLines(r.service_lines),
    price: num(r.price),
    previous_price: num(r.previous_price),
    price_starts_on: (r.price_starts_on as string | null) ?? null,
    billing_basis: r.billing_basis === 'per_month' || r.billing_basis === 'per_year' || r.billing_basis === 'per_hour' ? r.billing_basis : 'per_visit',
    taxable: r.taxable === true,
    pricing: readPricing(r.pricing ?? {}),
    pricing_inputs: inputs.ok ? inputs.value : {},
    tier_key: (r.tier_key as string | null) ?? null,
    steps: readSteps(r.steps ?? []),
    status: r.status === 'paused' || r.status === 'ended' ? r.status : 'active',
    start_date: String(r.start_date),
    end_date: (r.end_date as string | null) ?? null,
    paused_until: (r.paused_until as string | null) ?? null,
    seasons: Array.isArray(r.seasons) ? (r.seasons as Season[]) : [],
    preferred_weekday: num(r.preferred_weekday),
    default_sub_id: (r.default_sub_id as string | null) ?? null,
    route_position: num(r.route_position),
    one_off: r.one_off === true,
    included_services: readIncludedServices(r.included_services) ?? [],
    ...(readIncludedServices(r.included_services) === null ? { included_unreadable: true } : {}),
    created_by: String(r.created_by ?? ''),
    created_at: String(r.created_at ?? ''),
    updated_at: String(r.updated_at ?? ''),
  }
}

export type PlansLoad = { ready: boolean; plans: ServicePlan[] }

/** A customer's plans (or all of a company's), newest first. `ready: false` until the migration is applied. */
export async function loadServicePlans(
  admin: SupabaseClient,
  orgId: string,
  opts: { customerId?: string; ids?: string[]; templateId?: string } = {}
): Promise<PlansLoad> {
  const out: ServicePlan[] = []
  for (let from = 0; ; from += PAGE) {
    let q = orgDb(admin, orgId).from('service_plans').select(SERVICE_PLAN_COLUMNS)
    if (opts.customerId) q = q.eq('customer_id', opts.customerId)
    if (opts.ids) q = q.in('id', opts.ids)
    if (opts.templateId) q = q.eq('template_id', opts.templateId)
    const { data, error } = await q
      .order('created_at', { ascending: false })
      .order('id')
      .range(from, from + PAGE - 1)
    if (error) {
      if (!isServicePlansNotReadyError(error)) console.error('[service-plans] load failed', error)
      return { ready: false, plans: [] }
    }
    out.push(...((data ?? []) as Record<string, unknown>[]).map(planFromRow))
    if ((data ?? []).length < PAGE) break
  }
  await attachIncluded(admin, orgId, out)
  return { ready: true, plans: out }
}

/**
 * For the Customers list. `recurring` = customers with at least one ACTIVE plan (paused / ended do not count; an active
 * plan whose start date is still ahead counts — they signed up): the "Recurring" tag. `onPlan` = customers with any plan
 * at all, in any status — a plan is a sale, so they are customers, not prospects (a "New customer + plan" has no project
 * or won deal). Derived on read from service_plans — no stored flag. null = plans not set up yet.
 */
export async function loadPlanCustomerIds(admin: SupabaseClient, orgId: string): Promise<{ recurring: Set<string>; onPlan: Set<string> } | null> {
  const recurring = new Set<string>()
  const onPlan = new Set<string>()
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await orgDb(admin, orgId)
      .from('service_plans')
      .select('customer_id, status, one_off')
      .order('id')
      .range(from, from + PAGE - 1)
    if (error) {
      if (!isServicePlansNotReadyError(error)) console.error('[service-plans] plan customers failed', error)
      return null
    }
    for (const r of data ?? []) {
      if (!r.customer_id) continue
      onPlan.add(r.customer_id as string)
      // A one-off visit is a plan that starts and ends the same day: a sale, but not a recurring customer.
      if (r.status === 'active' && !isOneOffPlan(r as { one_off?: boolean | null })) recurring.add(r.customer_id as string)
    }
    if ((data ?? []).length < PAGE) break
  }
  return { recurring, onPlan }
}

export async function loadServicePlan(admin: SupabaseClient, orgId: string, planId: string): Promise<ServicePlan | null> {
  if (typeof planId !== 'string' || !planId) return null
  const { data, error } = await orgDb(admin, orgId).from('service_plans').select(SERVICE_PLAN_COLUMNS).eq('id', planId).maybeSingle()
  if (error) {
    if (!isServicePlansNotReadyError(error)) console.error('[service-plans] load one failed', error)
    return null
  }
  if (!data) return null
  const plan = planFromRow(data as Record<string, unknown>)
  await attachIncluded(admin, orgId, [plan])
  return plan
}

type Fail = { ok: false; status: number; error: string }
type Ref = { ok: true } | Fail

/** References in a save are this company's: the customer's own active property, an active trade, crews, people. */
async function checkRefs(admin: SupabaseClient, orgId: string, customerId: string | null, v: Partial<ServicePlanInput>): Promise<Ref> {
  const db = orgDb(admin, orgId)
  if (v.property_id !== undefined && customerId) {
    const { data } = await db.from('properties').select('id, active').eq('id', v.property_id).eq('customer_id', customerId).maybeSingle()
    if (!data)
      return {
        ok: false,
        status: 400,
        error: 'That property is not this customer’s',
      }
    if ((data as { active?: boolean }).active === false) return { ok: false, status: 400, error: 'That property is no longer serviced' }
  }
  if (v.trade !== undefined) {
    const trades = await loadOrgTrades(admin, orgId)
    if (!trades.some((t) => t.slug === v.trade && t.active))
      return {
        ok: false,
        status: 400,
        error: 'Pick one of your service types',
      }
  }
  const subIds = [v.default_sub_id, ...(v.steps ?? []).map((s) => s.subId)].filter((x): x is string => !!x)
  if (subIds.length) {
    const { data } = await db
      .from('sub_contractors')
      .select('id')
      .in('id', Array.from(new Set(subIds)))
    if ((data ?? []).length !== new Set(subIds).size) return { ok: false, status: 400, error: 'Pick one of your crews' }
  }
  const userIds = (v.steps ?? []).map((s) => s.userId).filter((x): x is string => !!x)
  if (userIds.length) {
    const { data } = await db
      .from('users')
      .select('id')
      .in('id', Array.from(new Set(userIds)))
      .eq('active', true)
    if ((data ?? []).length !== new Set(userIds).size)
      return {
        ok: false,
        status: 400,
        error: 'Pick who does each follow-on step',
      }
  }
  return { ok: true }
}

/**
 * "Billed per hour" (time & materials) only while the company has hourly billing on — otherwise the plan's visits would be
 * billed nowhere (Ready to bill leaves per-hour visits to Hours to bill). A plan / template already per hour stays editable.
 */
export async function hourlyBasisRefusal(orgId: string, basis: unknown, pricing: unknown, oldBasis?: string | null): Promise<Fail | null> {
  const tiers = pricing && typeof pricing === 'object' && Array.isArray((pricing as { tiers?: unknown }).tiers) ? ((pricing as { tiers: Array<{ billingBasis?: unknown }> }).tiers) : []
  const wantsHourly = (basis === HOURLY_BILLING_BASIS && oldBasis !== HOURLY_BILLING_BASIS) || tiers.some((t) => t.billingBasis === HOURLY_BILLING_BASIS)
  if (!wantsHourly) return null
  // Dynamic: org-features-server pulls in next/server, which this module's node callers (seed, tests) don't load.
  const { isOrgFeatureOn } = await import('@/lib/org-features-server')
  if (await isOrgFeatureOn(orgId, 'hourlyBilling')) return null
  return { ok: false, status: 400, error: 'Billing “per hour” needs Hourly billing turned on (Settings → Features)' }
}

/** Price from the plan's own rules: a tier's price if the home qualifies, else the typed (custom) price. */
function priced(
  v: Partial<ServicePlanInput>,
  base: Pick<ServicePlan, 'pricing' | 'tier_key' | 'price' | 'billing_basis' | 'pricing_inputs'> | null
): { ok: true; value: Partial<ServicePlanInput> } | Fail {
  const touches = ['pricing', 'tier_key', 'price', 'billing_basis', 'pricing_inputs'].some((k) => k in v)
  if (!touches && base) return { ok: true, value: v }
  const pricing = v.pricing ?? base?.pricing ?? EMPTY_PRICING
  const r = resolvePlanPricing(
    {
      tier_key: 'tier_key' in v ? (v.tier_key ?? null) : (base?.tier_key ?? null),
      price: 'price' in v ? (v.price ?? null) : (base?.price ?? null),
      billing_basis: v.billing_basis ?? base?.billing_basis ?? 'per_visit',
      pricing_inputs: v.pricing_inputs ?? base?.pricing_inputs ?? {},
    },
    pricing
  )
  if (!r.ok) return { ok: false, status: 400, error: r.error }
  return {
    ok: true,
    value: {
      ...v,
      price: r.price,
      billing_basis: r.billing_basis,
      tier_key: r.tier_key,
    },
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// History (service_plan_changes; same shape as supplier_audit_log)
// ---------------------------------------------------------------------------------------------------------------------

export type ChangeAction = 'created' | 'updated' | 'paused' | 'resumed' | 'ended' | 'template_applied' | 'auto_resumed' | 'auto_ended'

/** Best-effort: a failed history write is logged, never undoes the change (same as the supplier log). */
async function writeChange(
  admin: SupabaseClient,
  orgId: string,
  row: {
    plan_id?: string | null
    template_id?: string | null
    action: ChangeAction
    changed_by: string | null
    changes: FieldChange[]
    visit_effect?: VisitEffect | null
  }
): Promise<void> {
  const { error } = await orgDb(admin, orgId)
    .from('service_plan_changes')
    .insert({
      plan_id: row.plan_id ?? null,
      template_id: row.template_id ?? null,
      action: row.action,
      changed_by: row.changed_by,
      changes: row.changes,
      visit_effect: row.visit_effect ?? null,
    })
  if (error) console.error('[service-plans] history write failed', row.action, error)
}

export type HistoryEntry = {
  id: string
  action: ChangeAction
  at: string
  by: string | null
  lines: string[]
  effect: VisitEffect | null
}

/** A plan's (or template's) history, newest first, as lines people read. */
export async function loadChangeHistory(
  admin: SupabaseClient,
  orgId: string,
  subject: { planId?: string; templateId?: string },
  limit = 100
): Promise<HistoryEntry[]> {
  let q = orgDb(admin, orgId).from('service_plan_changes').select('id, action, changed_at, changed_by, changes, visit_effect')
  q = subject.planId ? q.eq('plan_id', subject.planId) : q.eq('template_id', subject.templateId ?? '')
  const { data, error } = await q.order('changed_at', { ascending: false }).limit(limit)
  if (error) return []
  const rows = (data ?? []) as Array<{
    id: string
    action: ChangeAction
    changed_at: string
    changed_by: string | null
    changes: FieldChange[] | null
    visit_effect: VisitEffect | null
  }>
  const userIds = Array.from(new Set(rows.map((r) => r.changed_by).filter((x): x is string => !!x)))
  const { data: users } = userIds.length ? await orgDb(admin, orgId).from('users').select('id, full_name').in('id', userIds) : { data: [] }
  const names = new Map(((users ?? []) as Array<{ id: string; full_name: string | null }>).map((u) => [u.id, u.full_name]))
  return rows.map((r) => ({
    id: r.id,
    action: r.action,
    at: r.changed_at,
    by: r.changed_by ? (names.get(r.changed_by) ?? 'Someone') : null,
    lines: (r.changes ?? []).map(describeChange),
    effect: r.visit_effect,
  }))
}

/** Field changes for the history, with ids shown as names (crew, property) and big json as short words. */
function planChanges(
  before: ServicePlan,
  patch: Record<string, unknown>,
  names: { crews?: Map<string, string>; properties?: Map<string, string> } = {}
): FieldChange[] {
  const show = (field: string, v: unknown): unknown => {
    if (v === null || v === undefined) return null
    if (field === 'default_sub_id') return names.crews?.get(String(v)) ?? v
    if (field === 'property_id') return names.properties?.get(String(v)) ?? v
    if (field === 'seasons') return (v as Season[]).map(seasonLabel)
    if (field === 'steps') return (v as Array<{ label: string }>).map((x) => x.label)
    if (field === 'service_lines') return (v as string[]).join(', ')
    if (field === 'included_services') return (v as IncludedService[]).map((x) => `${x.name} ×${x.per_year}${x.from ? ` from ${x.from}` : ''}${x.until ? ` until ${x.until}` : ''}`)
    if (field === 'pricing') return (v as { tiers: Array<{ label: string; price: number }> }).tiers.map((t) => `${t.label} $${t.price}`)
    return v
  }
  return diffFields(before as unknown as Record<string, unknown>, patch, PLAN_FIELD_LABELS).map((c) => ({
    ...c,
    old: show(c.field, c.old),
    new: show(c.field, c.new),
  }))
}

async function nameMaps(admin: SupabaseClient, orgId: string, crewIds: Array<string | null | undefined>, propIds: Array<string | null | undefined>) {
  const db = orgDb(admin, orgId)
  const c = Array.from(new Set(crewIds.filter((x): x is string => !!x)))
  const p = Array.from(new Set(propIds.filter((x): x is string => !!x)))
  const [crews, props] = await Promise.all([
    c.length ? db.from('sub_contractors').select('id, company_name').in('id', c) : Promise.resolve({ data: [] }),
    p.length ? db.from('properties').select('id, label, address_text').in('id', p) : Promise.resolve({ data: [] }),
  ])
  return {
    crews: new Map(((crews.data ?? []) as Array<{ id: string; company_name: string | null }>).map((x) => [x.id, x.company_name ?? 'Crew'])),
    properties: new Map(
      (
        (props.data ?? []) as Array<{
          id: string
          label: string | null
          address_text: string
        }>
      ).map((x) => [x.id, x.label || x.address_text])
    ),
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Templates (owner-managed; a plan copies its template at sale)
// ---------------------------------------------------------------------------------------------------------------------

export function templateFromRow(r: Record<string, unknown>): ServicePlanTemplate {
  return {
    id: String(r.id),
    org_id: String(r.org_id),
    name: String(r.name ?? ''),
    trade: String(r.trade ?? ''),
    description: (r.description as string | null) ?? null,
    service_lines: readServiceLines(r.service_lines),
    seasons: Array.isArray(r.seasons) ? (r.seasons as Season[]) : [],
    billing_basis: r.billing_basis === 'per_month' || r.billing_basis === 'per_year' || r.billing_basis === 'per_hour' ? r.billing_basis : 'per_visit',
    taxable: r.taxable === true,
    pricing: readPricing(r.pricing ?? {}),
    steps: readSteps(r.steps ?? []),
    included_services: includedOrThrow(r.included_services),
    term_months: num(r.term_months),
    active: r.active !== false,
    version: num(r.version) ?? 1,
    updated_at: String(r.updated_at ?? ''),
  }
}

export async function loadTemplates(
  admin: SupabaseClient,
  orgId: string,
  opts: { activeOnly?: boolean } = {}
): Promise<{ ready: boolean; templates: ServicePlanTemplate[] }> {
  let q = orgDb(admin, orgId).from('service_plan_templates').select(TEMPLATE_COLUMNS)
  if (opts.activeOnly) q = q.eq('active', true)
  const { data, error } = await q.order('name')
  if (error) {
    if (!isServicePlansNotReadyError(error)) console.error('[service-plans] templates load failed', error)
    return { ready: false, templates: [] }
  }
  const templates = ((data ?? []) as Record<string, unknown>[]).map(templateFromRow)
  await attachTemplateExtras(admin, orgId, templates)
  await attachTemplateImages(admin, orgId, templates)
  return { ready: true, templates }
}

/** Each template's photo, read apart (migration 202612050030). Decoration: a missing column or a failed read means no photo, never an error. */
async function attachTemplateImages(admin: SupabaseClient, orgId: string, templates: ServicePlanTemplate[]): Promise<void> {
  if (templates.length === 0) return
  const photos = await loadPhotoUrls(admin, orgId, 'service_plan_templates', templates.map((t) => t.id))
  for (const t of templates) t.image_url = photos.get(t.id) ?? null
}

/** Package fields of templates, read apart from TEMPLATE_COLUMNS (tolerant before migration 202612050010). */
async function attachTemplateExtras(admin: SupabaseClient, orgId: string, templates: ServicePlanTemplate[]): Promise<void> {
  if (templates.length === 0) return
  const { data, error } = await orgDb(admin, orgId).from('service_plan_templates').select('id, included_services, term_months').in('id', templates.map((t) => t.id))
  if (error) {
    if (isPackagesNotReadyError(error)) return
    // Fail closed: a template whose package could not be read is never treated as an ordinary one (a save would overwrite it).
    console.error('[service-plans] template packages load failed', error)
    throw new Error('Could not read the template’s package')
  }
  const by = new Map(((data ?? []) as Array<{ id: string; included_services: unknown; term_months: unknown }>).map((r) => [r.id, r]))
  for (const t of templates) {
    const r = by.get(t.id)
    t.included_services = includedOrThrow(r?.included_services)
    t.term_months = num(r?.term_months)
  }
}

export async function loadTemplate(admin: SupabaseClient, orgId: string, id: string): Promise<ServicePlanTemplate | null> {
  if (typeof id !== 'string' || !id) return null
  const { data } = await orgDb(admin, orgId).from('service_plan_templates').select(TEMPLATE_COLUMNS).eq('id', id).maybeSingle()
  if (!data) return null
  const t = templateFromRow(data as Record<string, unknown>)
  await attachTemplateExtras(admin, orgId, [t])
  await attachTemplateImages(admin, orgId, [t])
  return t
}

export type TemplateSave = { ok: true; template: ServicePlanTemplate } | Fail

export type TemplateSavePlan = {
  old: ServicePlanTemplate | null
  /** The clean values written to the row (package fields apart). */
  values: Partial<TemplateInput>
  pkgServices: IncludedService[] | undefined
  pkgTerm: number | null | undefined
  wantsPackage: boolean
  /** An edit: the package fields that really differ (only these are written). */
  pkgPatch: Record<string, unknown>
  /** An edit: exactly what the save changes (empty = nothing to save). */
  changes: FieldChange[]
}

/**
 * Everything a template save checks and works out, writing NOTHING: the same answer `saveTemplate` acts on, so a preview (the
 * AI connector's plan/package tools) shows exactly what the save writes.
 */
export async function planTemplateSave(admin: SupabaseClient, orgId: string, id: string | null, body: unknown): Promise<{ ok: true; plan: TemplateSavePlan } | Fail> {
  const old = id ? await loadTemplate(admin, orgId, id) : null
  if (id && !old) return { ok: false, status: 404, error: 'Template not found' }
  const clean = cleanTemplateInput(body, !!old, old)
  if (!clean.ok) return { ok: false, status: 400, error: clean.error }
  // Package fields are saved apart from the row (tolerant before migration 202612050010): never through the insert / update spread.
  const { included_services: pkgServices, term_months: pkgTerm, ...v } = clean.value
  const touchesPackage = pkgServices !== undefined || pkgTerm !== undefined
  const wantsPackage = (pkgServices?.length ?? 0) > 0 || pkgTerm != null
  const changesPackage =
    wantsPackage ||
    (!!old && ((pkgServices !== undefined && JSON.stringify(pkgServices) !== JSON.stringify(old.included_services)) || (pkgTerm !== undefined && pkgTerm !== old.term_months)))
  if (touchesPackage && changesPackage && !(await packagesReady(admin, orgId)))
    return { ok: false, status: 503, error: PACKAGES_NOT_READY }
  const hourly = await hourlyBasisRefusal(orgId, v.billing_basis, v.pricing, old?.billing_basis)
  if (hourly) return hourly
  const refs = await checkRefs(admin, orgId, null, {
    trade: v.trade,
    steps: v.steps,
  })
  if (!refs.ok) return refs
  const pkgPatch: Record<string, unknown> = {}
  let changes: FieldChange[] = []
  if (old) {
    // Only what really differs: an ordinary template sending empty package fields never touches the columns.
    if (pkgServices !== undefined && JSON.stringify(pkgServices) !== JSON.stringify(old.included_services)) pkgPatch.included_services = pkgServices
    if (pkgTerm !== undefined && pkgTerm !== old.term_months) pkgPatch.term_months = pkgTerm
    changes = diffFields(old as unknown as Record<string, unknown>, { ...v, ...pkgPatch } as Record<string, unknown>, TEMPLATE_FIELD_LABELS)
  }
  return { ok: true, plan: { old, values: v, pkgServices, pkgTerm, wantsPackage, pkgPatch, changes } }
}

/** Create or edit a template (owners). Each save bumps `version`; plans already sold keep their copy. */
export async function saveTemplate(admin: SupabaseClient, orgId: string, userId: string, id: string | null, body: unknown): Promise<TemplateSave> {
  const planned = await planTemplateSave(admin, orgId, id, body)
  if (!planned.ok) return planned
  const { old, values: v, pkgServices, pkgTerm, wantsPackage, pkgPatch, changes } = planned.plan
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  const db = orgDb(admin, orgId)
  if (!old) {
    const { data, error } = await db
      .from('service_plan_templates')
      // ONE write: the package fields ride along only when the migration is applied (probed above) and the template is a package.
      .insert({ ...v, ...(wantsPackage ? { included_services: pkgServices ?? [], term_months: pkgTerm ?? null } : {}), created_by: userId, updated_by: userId })
      .select(TEMPLATE_COLUMNS)
      .single()
    if (error || !data) {
      if (isServicePlansNotReadyError(error)) return { ok: false, status: 503, error: SERVICE_PLANS_NOT_READY }
      console.error('[service-plans] template create failed', error)
      return { ok: false, status: 500, error: 'Could not save the template' }
    }
    const t = templateFromRow(data as Record<string, unknown>)
    if (wantsPackage) {
      t.included_services = pkgServices ?? []
      t.term_months = pkgTerm ?? null
    }
    await writeChange(admin, orgId, {
      template_id: t.id,
      action: 'created',
      changed_by: userId,
      changes: [],
    })
    return { ok: true, template: t }
  }
  if (changes.length === 0) return { ok: true, template: old }
  let q = db
    .from('service_plan_templates')
    .update({ ...v, ...pkgPatch, version: old.version + 1, updated_by: userId })
    .eq('id', old.id)
  if (typeof b.expectedUpdatedAt === 'string') q = q.eq('updated_at', b.expectedUpdatedAt)
  const { data, error } = await q.select(TEMPLATE_COLUMNS)
  if (error) return { ok: false, status: 500, error: 'Could not save the template' }
  const row = (data ?? [])[0] as Record<string, unknown> | undefined
  if (!row)
    return {
      ok: false,
      status: 409,
      error: 'Someone just changed this template — refresh and try again',
    }
  const saved = templateFromRow(row)
  saved.included_services = old.included_services
  saved.term_months = old.term_months
  if ('included_services' in pkgPatch) saved.included_services = pkgPatch.included_services as IncludedService[]
  if ('term_months' in pkgPatch) saved.term_months = pkgPatch.term_months as number | null
  await writeChange(admin, orgId, {
    template_id: old.id,
    action: 'updated',
    changed_by: userId,
    changes,
  })
  return { ok: true, template: saved }
}

/**
 * A template's parts as plan values (what is copied at sale, or pushed later). Trade, name and description only at sale;
 * "What's included" (service_lines) at sale AND on the owner's push (editing a template alone never changes a sold plan).
 */
export function templatePlanValues(
  t: ServicePlanTemplate,
  atSale: boolean
): Partial<ServicePlanInput> & {
  template_id: string
  template_version: number
} {
  return {
    ...(atSale ? { trade: t.trade, name: t.name, description: t.description } : {}),
    service_lines: t.service_lines,
    seasons: t.seasons,
    billing_basis: t.billing_basis,
    taxable: t.taxable,
    pricing: t.pricing,
    steps: t.steps,
    // Only a package template carries the list (an ordinary plan's template never touches the plan's column).
    ...(t.included_services.length ? { included_services: t.included_services } : {}),
    template_id: t.id,
    template_version: t.version,
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Plans: create, edit (with preview), status changes, template push
// ---------------------------------------------------------------------------------------------------------------------

export type PlanSave = { ok: true; plan: ServicePlan; effect: VisitEffect; changes: FieldChange[]; /** The plan saved but a side save (machines) did not: say so, never fail. */ warning?: string } | Fail
export type PlanPreview =
  | {
      ok: true
      preview: true
      effect: VisitEffect
      changes: FieldChange[]
      summary: string
    }
  | Fail

/**
 * Sell a plan. With `template_id` the template is copied first (seasons, price rules, steps, billing, tax, name, trade)
 * and anything in the body overrides it for this one plan. The price comes from the plan's own rules.
 */
/**
 * A new plan's values (template copied, body on top, checked, priced) — or why not. `customerId` null = a check before
 * the customer exists (the new-customer flow): the property is not checked then, everything else is.
 */
async function prepareNewPlan(
  admin: SupabaseClient,
  orgId: string,
  customerId: string | null,
  body: unknown
): Promise<{ ok: true; base: Record<string, unknown>; v: ServicePlanInput; termEnd: string | null } | Fail> {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
  let base: Record<string, unknown> = {}
  let termMonths: number | null = null
  if (typeof b.template_id === 'string' && b.template_id) {
    const t = await loadTemplate(admin, orgId, b.template_id)
    if (!t || !t.active)
      return {
        ok: false,
        status: 400,
        error: 'That plan template is not offered',
      }
    base = templatePlanValues(t, true)
    if (t.included_services.length) termMonths = t.term_months ?? DEFAULT_TERM_MONTHS
  }
  const merged: Record<string, unknown> = {
    ...base,
    ...Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)),
  }
  // A package's term (Nathan, 2026-12-05: renewal): the plan does NOT end with the term. It records the term's last day
  // (`service_plans.term_end_date`, migration 202612050040) and continues month to month at the same price until cancelled, so
  // billing (`memberMonths`) and visits (`planVisitDates`) simply carry on — no renewal row, no second plan. An end date the form
  // names (the office's choice) still ends it. No template term = the default 12 months, the same term the quote shows.
  const termEnd = termMonths && typeof merged.start_date === 'string' && isYmd(merged.start_date) ? termEndDate(merged.start_date, termMonths) : null
  const clean = cleanPlanInput(merged)
  if (!clean.ok) return { ok: false, status: 400, error: clean.error }
  if ((clean.value.included_services?.length ?? 0) > 0 && !(await packagesReady(admin, orgId))) return { ok: false, status: 503, error: PACKAGES_NOT_READY }
  const refs = await checkRefs(admin, orgId, customerId, clean.value)
  if (!refs.ok) return refs
  const p = priced(clean.value, null)
  if (!p.ok) return p
  const hourly = await hourlyBasisRefusal(orgId, p.value.billing_basis, 'pricing' in clean.value ? clean.value.pricing : null)
  if (hourly) return hourly
  if (clean.value.equipment_item_ids) {
    const bad = await machinesRefusal(admin, orgId, clean.value.equipment_item_ids)
    if (bad) return bad
  }
  return { ok: true, base, v: p.value as ServicePlanInput, termEnd: (clean.value.included_services?.length ?? 0) > 0 ? termEnd : null }
}

export async function createServicePlan(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  customerId: string,
  body: unknown,
  now = new Date(),
  opts: { oneOff?: boolean; oneOffKey?: string | null; quoteLineId?: string; soldByUserId?: string | null; quoteApprovalId?: string | null } = {}
): Promise<PlanSave> {
  const prep = await prepareNewPlan(admin, orgId, customerId, body)
  if (!prep.ok) return prep
  const { base, v: prepared } = prep
  // Machines are saved after the insert (tolerant before migration 202612010060), never through the insert spread.
  const { equipment_item_ids: machines, included_services: pkg, ...v } = prepared
  // The term end (migration 202612050040) is a record only: before that column exists the plan is sold without it (it still
  // continues after its term; only the portal's "month to month since" line is missing). Nothing is written by a failed insert.
  const insertPlan = (withTermEnd: boolean) => orgDb(admin, orgId)
    .from('service_plans')
    .insert({
      ...v,
      description: v.description ?? null,
      template_id: (base.template_id as string | undefined) ?? null,
      template_version: (base.template_version as number | undefined) ?? null,
      customer_id: customerId,
      status: 'active',
      ...(pkg && pkg.length ? { included_services: pkg, ...(withTermEnd && prep.termEnd ? { term_end_date: prep.termEnd } : {}) } : {}),
      ...(opts.oneOff ? { one_off: true, ...(opts.oneOffKey ? { one_off_key: opts.oneOffKey } : {}) } : {}),
      created_by: userId,
      updated_by: userId,
      // The quote line this plan was sold on (unique): approving the same quote again can never make a second plan.
      ...(opts.quoteLineId ? { quote_line_id: opts.quoteLineId } : {}),
      // Who sold it (the deal's closer) and the approval: the hook for a future comp rule on PAID plan invoices (see CLAUDE.md).
      ...(opts.soldByUserId ? { sold_by_user_id: opts.soldByUserId } : {}),
      ...(opts.quoteApprovalId ? { quote_approval_id: opts.quoteApprovalId } : {}),
    })
    .select(SERVICE_PLAN_COLUMNS)
    .single()
  let { data, error } = await insertPlan(true)
  if (error && prep.termEnd && (error.code === '42703' || error.code === 'PGRST204') && /term_end_date/.test(String(error.message ?? ''))) ({ data, error } = await insertPlan(false))
  if (error || !data) {
    if (isServicePlansNotReadyError(error)) return { ok: false, status: 503, error: SERVICE_PLANS_NOT_READY }
    console.error('[service-plans] create failed', error)
    return { ok: false, status: 500, error: 'Could not save the plan' }
  }
  const plan = planFromRow(data as Record<string, unknown>)
  plan.included_services = pkg ?? []
  let warning: string | undefined
  if (machines) {
    const saved = await savePlanEquipment(admin, orgId, plan.id, machines)
    if (!saved.ok) warning = `The plan was made, but the machines did not save. ${saved.error}`
  }
  const { created } = await ensureServiceVisits(admin, orgId, {
    now,
    planIds: [plan.id],
  })
  const effect = { removed: 0, added: created, updated: 0 }
  await writeChange(admin, orgId, {
    plan_id: plan.id,
    action: 'created',
    changed_by: userId,
    changes: [],
    visit_effect: effect,
  })
  return { ok: true, plan, effect, changes: [], ...(warning ? { warning } : {}) }
}

/**
 * A plan brought over from another system (Move from Jobber, lib/jobber-import/db.ts). Same checks as a new plan, but it
 * arrives PAUSED with no resume date ("needs review": no visits are made until someone checks it and taps Resume), or
 * ENDED when it ended in the old system. No history row: the import run is its record, and a history row would point at the
 * plan and stop "Undo this import" from removing it. `importSourceId` keeps a re-run from making a second plan.
 */
export type OneOffVisitResult = { ok: true; visitId: string | null; workOrderNumber: string | null; date: string; /** The visit stands but its arrival time / Emergency could not be saved. */ warning?: string } | Fail

/**
 * A one-off visit for a customer's property: a plan that starts and ends on the day (lib/service-plans.ts `isOneOffPlan`), so
 * the visit is a normal `service_visit` work order — visit code, checklist, price snapshot for invoicing, crew-day stop.
 * Same plan writer (`createServicePlan`) and generator as every plan; nothing new is stored.
 * Optional `arrive_start` / `arrive_end` ('HH:MM', company zone; stored in scheduled_time_start / _end) and `emergency` (2026-12-22): checked BEFORE anything is made, then
 * saved through applyVisitAction 'time' (the one visit-time writer: history row, and the crew lead's alert for an emergency today).
 */
export async function createOneOffVisit(admin: SupabaseClient, orgId: string, userId: string, customerId: string, body: unknown, now = new Date()): Promise<OneOffVisitResult> {
  const timeZone = await loadOrgTimeZone(admin, orgId)
  const today = ymdInZone(now, timeZone)
  const clean = cleanOneOffVisit(body, today)
  if (!clean.ok) return { ok: false, status: 400, error: clean.error }
  // The request's own key (made by the sheet when it opens): the same key never makes a second visit.
  const rawKey = (body as { idempotency_key?: unknown } | null)?.idempotency_key
  const key = typeof rawKey === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(rawKey) ? rawKey : null
  const existing = async (): Promise<OneOffVisitResult | null> => {
    if (!key) return null
    const { data } = await orgDb(admin, orgId).from('service_plans').select('id, customer_id, start_date').eq('one_off_key', key).maybeSingle()
    const row = data as { id: string; customer_id: string; start_date: string } | null
    if (!row || row.customer_id !== customerId) return null
    const v = await loadVisits(admin, orgId, { from: row.start_date, to: row.start_date, planId: row.id, accessNotes: false })
    return { ok: true, visitId: v[0]?.id ?? null, workOrderNumber: v[0]?.workOrderNumber ?? null, date: row.start_date }
  }
  // A retry (same key) answers with the first visit and sends nothing again, whatever its time fields say now.
  const again = await existing()
  if (again) return again
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const timeRaw = { start: b.arrive_start, end: b.arrive_end, emergency: b.emergency }
  const wantsTime = asksForVisitTime(timeRaw)
  let time: VisitTime | null = null
  if (wantsTime) {
    if (timeRaw.emergency === true && !(await emergencyReady(admin, orgId))) return { ok: false, status: 503, error: EMERGENCY_NOT_READY }
    const checked = cleanVisitTime(timeRaw, clean.value.date, timeZone, now)
    if (!checked.ok) return { ok: false, status: 400, error: checked.error }
    time = checked.value
  }
  const made = await createServicePlan(admin, orgId, userId, customerId, oneOffPlanBody(clean.value), now, { oneOff: true, oneOffKey: key })
  if (!made.ok) return (await existing()) ?? made // a racing double-submit lost the unique key: answer with the winner's visit
  const visits = await loadVisits(admin, orgId, { from: clean.value.date, to: clean.value.date, planId: made.plan.id, accessNotes: false })
  const visitId = visits[0]?.id ?? null
  let warning: string | undefined
  if (time && !sameVisitTime(time, NO_VISIT_TIME)) {
    const saved = visitId ? await applyVisitAction(admin, orgId, visitId, { action: 'time', ...time }, { userId, subId: null }, { now }) : { ok: false as const, status: 409 as const, error: 'no visit' }
    if (!saved.ok) warning = 'Visit added, but its arrival time / Emergency was not saved. Set it from the visit.'
  }
  return { ok: true, visitId, workOrderNumber: visits[0]?.workOrderNumber ?? null, date: clean.value.date, ...(warning ? { warning } : {}) }
}

export async function createImportedServicePlan(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  customerId: string,
  body: Record<string, unknown>,
  opts: { importSource: 'jobber'; importSourceId: string; ended: boolean; now?: Date }
): Promise<{ ok: true; plan: ServicePlan } | Fail> {
  const prep = await prepareNewPlan(admin, orgId, customerId, body)
  if (!prep.ok) return prep
  const v = prep.v
  const { data, error } = await orgDb(admin, orgId)
    .from('service_plans')
    .insert({
      ...v,
      description: v.description ?? null,
      template_id: null,
      template_version: null,
      customer_id: customerId,
      status: opts.ended ? 'ended' : 'paused',
      paused_until: null,
      ended_at: opts.ended ? (opts.now ?? new Date()).toISOString() : null,
      created_by: userId,
      updated_by: userId,
      import_source: opts.importSource,
      import_source_id: opts.importSourceId,
    })
    .select(SERVICE_PLAN_COLUMNS)
    .single()
  if (error || !data) {
    if (isServicePlansNotReadyError(error)) return { ok: false, status: 503, error: SERVICE_PLANS_NOT_READY }
    if (error?.code === '23505') return { ok: false, status: 409, error: 'already imported' }
    console.error('[service-plans] import create failed', error)
    return { ok: false, status: 500, error: error?.message ?? 'Could not save the plan' }
  }
  return { ok: true, plan: planFromRow(data as Record<string, unknown>) }
}

/** The values an import would write over an imported plan (checked like an edit). Used for a re-run's update. */
export async function cleanImportedPlanPatch(
  admin: SupabaseClient,
  orgId: string,
  customerId: string,
  body: Record<string, unknown>
): Promise<{ ok: true; patch: Record<string, unknown> } | Fail> {
  const prep = await prepareNewPlan(admin, orgId, customerId, body)
  if (!prep.ok) return prep
  return { ok: true, patch: { ...prep.v, description: prep.v.description ?? null } }
}

const PENDING_PROPERTY = 'pending-property'

export type NewCustomerPlanResult =
  | { ok: true; customerId: string; matchedExisting: boolean; plan: ServicePlan; effect: VisitEffect }
  | { ok: false; status: number; error: string; customerId?: string }

/**
 * The customer's property at this address (the same home may already be on file: matched by letters and digits only, so
 * "12 Oak St." finds "12 oak st"), else a new one made from `propertyBody`. THE one match rule: "New customer + plan" and an
 * approved quote's recurring plan (lib/quotes/recurring-plans.ts) both come through here.
 */
export async function findOrCreateProperty(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  customerId: string,
  addressText: string,
  propertyBody: unknown,
  opts: { accessNotes: boolean; known?: Array<{ id: string; address_text: string }>; knownDevelopments?: readonly Development[] }
): Promise<{ ok: true; propertyId: string; created: boolean } | { ok: false; status: number; error: string }> {
  // A caller adding many (Add lots) passes the customer's properties once and gets each new one appended, instead of one load per row.
  const existing = opts.known ?? (await loadCustomerProperties(admin, orgId, customerId, { accessNotes: false })).properties
  const match = existing.find((p) => propertyAddressKey(p.address_text) === propertyAddressKey(addressText))?.id ?? null
  if (match) return { ok: true, propertyId: match, created: false }
  const made = await createProperty(admin, orgId, userId, customerId, propertyBody, { accessNotes: opts.accessNotes, knownDevelopments: opts.knownDevelopments })
  if (!made.ok) return { ok: false, status: made.status, error: made.error }
  opts.known?.push({ id: made.property.id, address_text: made.property.address_text })
  return { ok: true, propertyId: made.property.id, created: true }
}

/**
 * "New customer + plan" in one go (Visits board / customers list): the customer (the one matching rule, `upsertCustomer`
 * — a phone or email already on file reuses that customer), their property, then the plan. Everything is checked first,
 * so a bad plan creates nobody. If the plan save itself fails afterwards, the customer and property stay (said in the
 * error, with the customer id, so the office can finish on the Customer File).
 */
export async function createCustomerWithPlan(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  body: unknown,
  opts: { accessNotes: boolean; now?: Date }
): Promise<NewCustomerPlanResult> {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
  const c = (b.customer && typeof b.customer === 'object' ? b.customer : {}) as Record<string, unknown>
  const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)
  const name = text(c.name, 120)
  if (!name) return { ok: false, status: 400, error: 'Enter the customer’s name' }
  const phone = text(c.phone, 40)
  const email = text(c.email, 254)
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, status: 400, error: 'Check the email address' }
  const prop = cleanPropertyInput(b.property, 'create')
  if (!prop.ok) return { ok: false, status: 400, error: prop.error }
  const planBody = b.plan && typeof b.plan === 'object' ? (b.plan as Record<string, unknown>) : {}
  const pre = await prepareNewPlan(admin, orgId, null, { ...planBody, property_id: PENDING_PROPERTY })
  if (!pre.ok) return pre

  const addressText = String(prop.value.address_text ?? '')
  const { customer_id: customerId, created } = await upsertCustomer(admin, orgId, { name, phone, email, address_text: addressText })
  // A work category picked on the form (blank = not set). Never overwrites what a matched customer already has; a bad pick never blocks the plan.
  if (c.category) await setCustomerCategory(admin, orgId, customerId, c.category, { onlyIfBlank: true })
  const found = await findOrCreateProperty(admin, orgId, userId, customerId, addressText, b.property, { accessNotes: opts.accessNotes })
  if (!found.ok) return { ok: false, status: found.status, error: found.error, customerId }
  const propertyId = found.propertyId
  const plan = await createServicePlan(admin, orgId, userId, customerId, { ...planBody, property_id: propertyId }, opts.now)
  if (!plan.ok) return { ok: false, status: plan.status, error: `The customer was saved, but not the plan: ${plan.error}`, customerId }
  return { ok: true, customerId, matchedExisting: !created, plan: plan.plan, effect: plan.effect }
}

/** Pure-ish: the patch an edit or status change would make, or why not (validation + reference checks). */
async function planPatch(
  admin: SupabaseClient,
  orgId: string,
  old: ServicePlan,
  body: Record<string, unknown>,
  statusChange: PlanStatusChange | null,
  today: string,
  now: Date
): Promise<{ ok: true; patch: Record<string, unknown>; action: ChangeAction } | Fail> {
  if (old.status === 'ended') return { ok: false, status: 400, error: 'This plan has ended' }
  if (statusChange) {
    if (statusChange.action === 'pause')
      return {
        ok: true,
        patch: { status: 'paused', paused_until: statusChange.until },
        action: 'paused',
      }
    if (statusChange.action === 'resume')
      return {
        ok: true,
        patch: { status: 'active', paused_until: null },
        action: 'resumed',
      }
    const on = statusChange.on ?? today
    if (on < old.start_date)
      return {
        ok: false,
        status: 400,
        error: 'The end date is before the plan started',
      }
    // Ending in the future = an end date; ending today or earlier = ended now.
    return {
      ok: true,
      patch:
        on > today
          ? { end_date: on }
          : {
              status: 'ended',
              end_date: on,
              ended_at: now.toISOString(),
              paused_until: null,
            },
      action: on > today ? 'updated' : 'ended',
    }
  }
  const clean = cleanPlanInput(body, true)
  if (!clean.ok) return { ok: false, status: 400, error: clean.error }
  // Machines are saved beside the plan transaction (updateServicePlan → equipmentEdit), never through the patch.
  const { equipment_item_ids: _machines, ...v } = clean.value
  const start = v.start_date ?? old.start_date
  const end = 'end_date' in v ? (v.end_date ?? null) : old.end_date
  if (end && end < start)
    return {
      ok: false,
      status: 400,
      error: 'End date is before the start date',
    }
  const refs = await checkRefs(admin, orgId, old.customer_id, v)
  if (!refs.ok) return refs
  const p = priced(v, old)
  if (!p.ok) return p
  const hourly = await hourlyBasisRefusal(orgId, p.value.billing_basis, 'pricing' in v ? v.pricing : null, old.billing_basis)
  if (hourly) return hourly
  // "New price starts on <day>": slots before it keep today's price (the visits already on the calendar and any made later).
  const startsRaw = body.price_starts_on
  if (startsRaw != null && startsRaw !== '' && !(typeof startsRaw === 'string' && isYmd(startsRaw)))
    return { ok: false, status: 400, error: 'Pick the day the new price starts' }
  const newPrice = 'price' in p.value ? (p.value.price ?? null) : old.price
  const schedule = priceScheduleFor(old, newPrice, (startsRaw as string | null | undefined) || null, today)
  // Keep only real changes, so the history and the preview say exactly what moved.
  const patch = Object.fromEntries(
    Object.entries({ ...p.value, ...(schedule ?? {}) }).filter(([k, val]) => !sameValue((old as unknown as Record<string, unknown>)[k], val))
  )
  return { ok: true, patch, action: 'updated' }
}

type FutureVisit = ExistingVisit & PreviewVisitFields

/** Future service visits of a plan with what the save and the preview compare (price / tax from the charges table). */
async function futureVisits(admin: SupabaseClient, orgId: string, planId: string, fromYmd: string): Promise<FutureVisit[]> {
  const db = orgDb(admin, orgId)
  const { data, error } = await db
    .from('work_orders')
    .select('id, visit_step, status, service_planned_date, scheduled_date, assigned_sub_id, completed_at, title, description, trade, property_id')
    .eq('service_plan_id', planId)
    .eq('work_order_type', SERVICE_VISIT_TYPE)
    .eq('visit_step', SERVICE_STEP)
    .gte('service_planned_date', fromYmd)
  if (error) throw error
  const rows = (data ?? []) as Array<
    ExistingVisit & {
      title: string | null
      description: string | null
      trade: string | null
      property_id: string | null
    }
  >
  const charges = await loadCharges(
    admin,
    orgId,
    rows.map((r) => r.id)
  )
  return rows.map((r) => {
    const c = charges.get(r.id)
    return {
      ...r,
      price: c ? c.price : undefined,
      taxable: c ? c.taxable : undefined,
    }
  })
}

/** Price / tax snapshots for visits (service-role table; never on work_orders). Chunked: ≤ 200 ids a request. */
async function loadCharges(admin: SupabaseClient, orgId: string, ids: string[]): Promise<Map<string, { price: number | null; taxable: boolean }>> {
  const out = new Map<string, { price: number | null; taxable: boolean }>()
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const { data, error } = await orgDb(admin, orgId)
      .from('service_visit_charges')
      .select('work_order_id, price, taxable')
      .in('work_order_id', ids.slice(i, i + ID_CHUNK))
    if (error) throw error
    for (const r of (data ?? []) as Array<{
      work_order_id: string
      price: unknown
      taxable: boolean | null
    }>)
      out.set(r.work_order_id, {
        price: num(r.price),
        taxable: r.taxable === true,
      })
  }
  return out
}

/** RPC errors → the answer a route gives. */
function rpcFail(error: { code?: string; message?: string }): Fail {
  if (isChangedMeanwhile(error))
    return {
      ok: false,
      status: 409,
      error: 'Someone just changed this plan — refresh and try again',
    }
  if (error.code === 'P0002') return { ok: false, status: 404, error: 'Plan not found' }
  if (isServicePlansNotReadyError(error)) return { ok: false, status: 503, error: SERVICE_PLANS_NOT_READY }
  console.error('[service-plans] save failed', error)
  return { ok: false, status: 500, error: 'Could not save the plan' }
}

/**
 * A plan edit's machines (price-book items the plan's visits use by default). They live beside the plan transaction, like "What's
 * included": a visit never changes because of them (a visit with no list of its own reads the plan's when the sheet is made).
 * Returns null when the request does not name machines or names the ones already set.
 */
async function equipmentEdit(
  admin: SupabaseClient,
  orgId: string,
  planId: string,
  b: Record<string, unknown>
): Promise<{ ok: true; change: { ids: string[] | null; entry: FieldChange } | null } | Fail> {
  if (!('equipment_item_ids' in b)) return { ok: true, change: null }
  const clean = cleanEquipmentIds(b.equipment_item_ids)
  if (!clean.ok) return { ok: false, status: 400, error: clean.error }
  const before = (await loadPlanEquipment(admin, orgId, [planId])).get(planId) ?? null
  if (clean.value) {
    const bad = await machinesRefusal(admin, orgId, clean.value, before ?? [])
    if (bad) return bad
  }
  if (sameIds(before, clean.value)) return { ok: true, change: null }
  const names = await loadEquipmentNames(admin, orgId, [...(before ?? []), ...(clean.value ?? [])])
  const show = (ids: string[] | null) => (ids ? ids.map((i) => names.get(i) ?? 'Machine') : null)
  return { ok: true, change: { ids: clean.value, entry: { field: 'equipment_item_ids', label: 'Machines', old: show(before), new: show(clean.value) } } }
}

/**
 * Edit a plan or change its status. `preview: true` in the body = say what would change (fields + visits removed /
 * added / updated) and write nothing. Otherwise: save, bring future unstarted visits in line, top up the horizon and
 * write the history. Done / skipped visits and anything today or earlier never change. `expectedUpdatedAt` guards two
 * people saving at once.
 */
export async function updateServicePlan(
  admin: SupabaseClient,
  orgId: string,
  userId: string | null,
  planId: string,
  body: unknown,
  statusChange: PlanStatusChange | null,
  now = new Date(),
  opts: { action?: ChangeAction; extraPatch?: Record<string, unknown>; extraChanges?: FieldChange[] } = {}
): Promise<PlanSave | PlanPreview> {
  const old = await loadServicePlan(admin, orgId, planId)
  if (!old) return { ok: false, status: 404, error: 'Plan not found' }
  if (old.included_unreadable) return { ok: false, status: 503, error: INCLUDED_UNREADABLE }
  const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
  const timeZone = await loadOrgTimeZone(admin, orgId)
  const today = ymdInZone(now, timeZone)
  const made = await planPatch(admin, orgId, old, b, statusChange, today, now)
  if (!made.ok) return made
  // Server-set columns a body may never carry (e.g. the template version a push brings the plan to).
  const patch = { ...made.patch, ...(opts.extraPatch ?? {}) }
  const names = await nameMaps(
    admin,
    orgId,
    [old.default_sub_id, patch.default_sub_id as string | undefined],
    [old.property_id, patch.property_id as string | undefined]
  )
  const changes = [...(opts.extraChanges ?? []), ...planChanges(old, patch, names)]
  const machines = await equipmentEdit(admin, orgId, planId, b)
  if (!machines.ok) return machines
  if (machines.change) changes.push(machines.change.entry)
  const next = { ...old, ...patch } as ServicePlan

  if (b.preview === true) {
    const effect = previewVisitEffect(await futureVisits(admin, orgId, old.id, today), old, next, today)
    return {
      ok: true,
      preview: true,
      effect,
      changes,
      summary: describeVisitEffect(effect),
    }
  }
  if (Object.keys(patch).length === 0 && !machines.change) return { ok: false, status: 400, error: 'Nothing changed' }
  if (Object.keys(patch).length === 0 && machines.change) {
    // Machines only: nothing about a visit's day, crew or price moves, so there is no plan transaction to run.
    const saved = await savePlanEquipment(admin, orgId, planId, machines.change.ids)
    if (!saved.ok) return saved
    const effect: VisitEffect = { removed: 0, added: 0, updated: 0 }
    await writeChange(admin, orgId, { plan_id: planId, action: opts.action ?? made.action, changed_by: userId, changes, visit_effect: effect })
    const fresh = await loadServicePlan(admin, orgId, planId)
    return { ok: true, plan: fresh ?? old, effect, changes }
  }

  // The plan row and its visit changes in ONE transaction, under the plan's lock (service_plan_save).
  const steps = await regenerationSteps(admin, orgId, old, next, today)
  // `service_lines` (what was sold) never changes a visit's date / crew / price, so it is written beside the transaction,
  // not inside it (service_plan_save lists its columns; it is read live by the crew page).
  const { service_lines: newLines, ...rpcPatch } = patch
  const newIncluded = patch.included_services
  if (newIncluded !== undefined && !(await packagesReady(admin, orgId))) return { ok: false, status: 503, error: PACKAGES_NOT_READY }
  const { data, error } = await admin.rpc('service_plan_save', {
    p_org_id: orgId,
    p_plan_id: planId,
    p_expected_updated_at: typeof b.expectedUpdatedAt === 'string' ? b.expectedUpdatedAt : null,
    // included_services travels inside the patch: service_plan_save (migration 202612050010) writes it with the visit changes, in one transaction.
    p_patch: { ...rpcPatch, updated_by: userId },
    p_remove: steps.remove,
    p_updates: steps.updates,
  })
  if (error) return rpcFail(error)
  const out = data as {
    plan: Record<string, unknown>
    removed: number
    cancelled: number
    updated: number
  }
  let plan = planFromRow(out.plan)
  if (Array.isArray(newLines)) {
    const { data: saved, error: linesError } = await orgDb(admin, orgId)
      .from('service_plans')
      .update({ service_lines: newLines })
      .eq('id', plan.id)
      .select(SERVICE_PLAN_COLUMNS)
      .single()
    if (linesError || !saved) {
      console.error('[service-plans] service lines save failed', linesError)
      return { ok: false, status: 500, error: 'Saved, but “What’s included” did not save. Try again.' }
    }
    plan = planFromRow(saved as Record<string, unknown>)
  }
  // After the commit a side save failing warns and carries on: visits are topped up and the history is written (without the machines line).
  let warning: string | undefined
  let historyChanges = changes
  if (machines.change) {
    const saved = await savePlanEquipment(admin, orgId, plan.id, machines.change.ids)
    if (!saved.ok) {
      warning = `Saved, but the machines did not save. ${saved.error}`
      historyChanges = changes.filter((c) => c !== machines.change?.entry)
    }
  }
  const { created } = await ensureServiceVisits(admin, orgId, {
    now,
    planIds: [plan.id],
    timeZone,
  })
  const effect: VisitEffect = {
    removed: (out.removed ?? 0) + (out.cancelled ?? 0),
    added: created,
    updated: steps.changed,
  }
  await writeChange(admin, orgId, {
    plan_id: plan.id,
    action: opts.action ?? made.action,
    changed_by: userId,
    changes: historyChanges,
    visit_effect: effect,
  })
  return { ok: true, plan, effect, changes: historyChanges, ...(warning ? { warning } : {}) }
}

/**
 * Push a template's current version to plans sold from it (owners, on purpose). Copies seasons, price rules, steps,
 * billing and tax — never the plan's property, crew, day, name or dates. A plan on a tier gets the tier's new price if
 * the home still qualifies; otherwise it keeps its price as a custom price (listed in `needsPriceCheck`). Ended plans
 * are skipped. `preview` = totals only, nothing written. Each plan is its own save: one that fails (a conflict, a crew
 * since removed, …) is listed in `failed` with why, and the others still go through — the preview lists the same ones.
 */
export async function applyTemplateToPlans(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  templateId: string,
  opts: { preview: boolean; planIds?: string[]; now?: Date; priceStartsOn?: string | null }
): Promise<
  | {
      ok: true
      plans: number
      effect: VisitEffect
      needsPriceCheck: string[]
      failed: Array<{ planId: string; name: string; error: string }>
      summary: string
    }
  | Fail
> {
  const t = await loadTemplate(admin, orgId, templateId)
  if (!t) return { ok: false, status: 404, error: 'Template not found' }
  const { plans } = await loadServicePlans(admin, orgId, { templateId })
  const targets = plans.filter((p) => p.status !== 'ended' && (p.template_version ?? 0) < t.version && (!opts.planIds || opts.planIds.includes(p.id)))
  const total: VisitEffect = { removed: 0, added: 0, updated: 0 }
  const needsPriceCheck: string[] = []
  const failed: Array<{ planId: string; name: string; error: string }> = []
  let done = 0
  for (const p of targets) {
    try {
      const { template_id: _t, template_version, ...values } = templatePlanValues(t, false) as Record<string, unknown>
      // The plan's price under the new rules: its tier's new price if the home still fits; otherwise it keeps what it pays,
      // as a custom price (allowed for this plan even if the template no longer sells custom), and the owner is told.
      const fits = resolvePlanPricing(
        {
          tier_key: p.tier_key,
          price: p.price,
          billing_basis: p.billing_basis,
          pricing_inputs: p.pricing_inputs,
        },
        t.pricing
      ).ok
      if (!fits) {
        values.tier_key = null
        values.pricing = { ...t.pricing, allowCustom: true }
        needsPriceCheck.push(p.name)
      }
      let includedPatch: IncludedService[] | undefined
      if (p.included_services.length && !t.included_services.length) values.included_services = []
      else if (t.included_services.length && p.included_services.some((x) => x.from || x.until)) {
        // A plan changed to this package keeps the entries of the one before (visits already made); only the ones in force follow the template.
        delete values.included_services
        includedPatch = refreshCurrentIncluded(p.included_services, t.included_services)
      }
      if (!fits || !p.tier_key) {
        values.price = p.price
        values.billing_basis = p.billing_basis
      }
      const r = await updateServicePlan(admin, orgId, userId, p.id, { ...values, price_starts_on: opts.priceStartsOn ?? null, preview: opts.preview }, null, opts.now, {
        action: 'template_applied',
        extraPatch: { template_version, ...(includedPatch ? { included_services: includedPatch } : {}) },
      })
      if (!r.ok) {
        failed.push({ planId: p.id, name: p.name, error: r.error })
        continue
      }
      done += 1
      total.removed += r.effect.removed
      total.added += r.effect.added
      total.updated += r.effect.updated
    } catch (e) {
      console.error('[service-plans] template push failed for plan', p.id, e)
      failed.push({
        planId: p.id,
        name: p.name,
        error: 'Could not update this plan',
      })
    }
  }
  const verb = opts.preview ? 'would update' : 'updated'
  const summary = [
    `${done} plan${done === 1 ? '' : 's'} ${verb}: ${describeVisitEffect(total)}`,
    needsPriceCheck.length ? `${needsPriceCheck.length} no longer fit their price tier and keep their current price — check them.` : null,
    failed.length ? `${failed.length} can’t be updated: ${failed.map((f) => `${f.name} (${f.error})`).join('; ')}.` : null,
  ]
    .filter(Boolean)
    .join(' ')
  return {
    ok: true,
    plans: done,
    effect: total,
    needsPriceCheck,
    failed,
    summary,
  }
}

/**
 * What a save does to visits (computed here, written by service_plan_save in the same transaction as the plan): future
 * unstarted visits whose slot the new schedule dropped are removed (the SQL cancels instead when one has photos at that
 * moment); kept ones get the plan's name / notes / trade / property / price / tax, and the new default crew only if
 * their crew was the old default. Visits today or earlier, and every done / skipped / cancelled visit, are never in it.
 */
async function regenerationSteps(
  admin: SupabaseClient,
  orgId: string,
  old: ServicePlan,
  plan: ServicePlan,
  today: string
): Promise<{
  remove: string[]
  updates: Array<Record<string, unknown>>
  changed: number
}> {
  const tomorrow = addDaysYmd(today, 1)
  const visits = await futureVisits(admin, orgId, plan.id, tomorrow)
  const newDates = new Set(planVisitDates(plan, tomorrow, addDaysYmd(today, 3650)))
  const { remove, keep } = regenerationPlan(visits, newDates, today)
  const refresh = keep.filter((v) => visitNeedsRefresh(v, old, plan))
  if (!refresh.length) return { remove, updates: [], changed: 0 }
  const address = plan.property_id !== old.property_id ? ((await propertyAddressFields(admin, orgId, [plan.property_id])).get(plan.property_id) ?? {}) : {}
  const set = {
    title: plan.name,
    description: plan.description,
    trade: plan.trade,
    property_id: plan.property_id,
    ...address,
  }
  // One update per (crew, price): with "new price starts on" a kept visit's price depends on its slot day.
  const groups = new Map<string, { crew: string; price: number | null; ids: string[] }>()
  for (const v of refresh) {
    const crew = crewAfterEdit(v.assigned_sub_id, old.default_sub_id, plan.default_sub_id) ?? ''
    const price = visitPrice(plan, v.service_planned_date)
    const key = `${crew}|${price}`
    const g = groups.get(key) ?? { crew, price, ids: [] }
    g.ids.push(v.id)
    groups.set(key, g)
  }
  const updates = Array.from(groups.values()).map((g) => ({
    ids: g.ids,
    set: { ...set, assigned_sub_id: g.crew || null },
    charge: { price: g.price, taxable: plan.taxable },
  }))
  return { remove, updates, changed: refresh.length }
}

/** Address columns for visit rows, from the property (work_orders keeps its own copy for the older lists). */
async function propertyAddressFields(admin: SupabaseClient, orgId: string, propertyIds: string[]): Promise<Map<string, Record<string, string | null>>> {
  const out = new Map<string, Record<string, string | null>>()
  for (let i = 0; i < propertyIds.length; i += 200) {
    const { data, error } = await orgDb(admin, orgId)
      .from('properties')
      .select('id, address_line1, city, state, zip, address_text')
      .in('id', propertyIds.slice(i, i + 200))
    if (error) throw error
    for (const p of (data ?? []) as Array<Record<string, string | null>>) {
      out.set(String(p.id), {
        address: p.address_line1 || p.address_text,
        city: p.city ?? null,
        state: p.state ?? null,
        zip: p.zip ?? null,
      })
    }
  }
  return out
}

/**
 * THE visit generator. For each active plan (and paused plans whose resume date has come — they flip back to active
 * here), every planned date from today to the horizon that has no visit row yet gets one. Idempotent: a slot that
 * already has a row — in any status, on any day it was moved to — is never created again.
 */
export async function ensureServiceVisits(
  admin: SupabaseClient,
  orgId: string,
  opts: { now?: Date; timeZone?: string; planIds?: string[] } = {}
): Promise<{ created: number; resumed: number }> {
  const now = opts.now ?? new Date()
  const timeZone = opts.timeZone ?? (await loadOrgTimeZone(admin, orgId))
  const today = ymdInZone(now, timeZone)
  const { from, to } = visitHorizon(today)
  const db = orgDb(admin, orgId)

  const { ready, plans: all } = await loadServicePlans(admin, orgId, opts.planIds ? { ids: opts.planIds } : {})
  if (!ready) return { created: 0, resumed: 0 }

  // A pause whose resume date has come ends here (the plan reads "active" again everywhere).
  let resumed = 0
  for (const p of all.filter((x) => x.status === 'paused' && x.paused_until && x.paused_until <= today)) {
    const { data, error } = await db.from('service_plans').update({ status: 'active', paused_until: null }).eq('id', p.id).eq('status', 'paused').select('id')
    if (error) throw error
    if ((data ?? []).length) {
      resumed += 1
      await writeChange(admin, orgId, {
        plan_id: p.id,
        action: 'auto_resumed',
        changed_by: null,
        changes: [
          {
            field: 'status',
            label: PLAN_FIELD_LABELS.status,
            old: 'paused',
            new: 'active',
          },
        ],
      })
      p.status = 'active'
      p.paused_until = null
    }
  }

  // A plan whose end date has passed is ended (the card and every list then say so).
  for (const p of all.filter((x) => x.status !== 'ended' && x.end_date && x.end_date < today)) {
    const { data: ended, error } = await db
      .from('service_plans')
      .update({
        status: 'ended',
        ended_at: now.toISOString(),
        paused_until: null,
      })
      .eq('id', p.id)
      .neq('status', 'ended')
      .select('id')
    if (error) throw error
    if ((ended ?? []).length)
      await writeChange(admin, orgId, {
        plan_id: p.id,
        action: 'auto_ended',
        changed_by: null,
        changes: [
          {
            field: 'status',
            label: PLAN_FIELD_LABELS.status,
            old: p.status,
            new: 'ended',
          },
        ],
      })
    p.status = 'ended'
  }

  const plans = all.filter((p) => p.status !== 'ended' && !p.included_unreadable)
  const wanted = plans.map((p) => ({ plan: p, dates: planVisitDates(p, from, to) })).filter((x) => x.dates.length)
  if (wanted.length === 0) return { created: 0, resumed }

  const planIds = wanted.map((w) => w.plan.id)
  const have = new Set<string>()
  for (let i = 0; i < planIds.length; i += 200) {
    for (let page = 0; ; page += PAGE) {
      const { data, error } = await db
        .from('work_orders')
        .select('service_plan_id, service_planned_date')
        .in('service_plan_id', planIds.slice(i, i + 200))
        .eq('visit_step', SERVICE_STEP)
        .gte('service_planned_date', from)
        .order('id')
        .range(page, page + PAGE - 1)
      if (error) throw error
      for (const r of (data ?? []) as Array<{
        service_plan_id: string
        service_planned_date: string
      }>)
        have.add(`${r.service_plan_id}|${r.service_planned_date}`)
      if ((data ?? []).length < PAGE) break
    }
  }

  const addresses = await propertyAddressFields(admin, orgId, Array.from(new Set(wanted.map((w) => w.plan.property_id))))
  let created = 0
  // One call per plan, under the plan's lock, and only if the plan is still the version these slots came from — so a
  // board load racing a plan save can never put back visits the save just removed (the save runs its own generator).
  for (const { plan, dates } of wanted) {
    const rows = dates
      .filter((d) => !have.has(`${plan.id}|${d}`))
      .map((d) => ({
        visit_step: SERVICE_STEP,
        service_planned_date: d,
        scheduled_date: d,
        assigned_sub_id: plan.default_sub_id,
        title: plan.name,
        description: plan.description,
        price: visitPrice(plan, d),
        taxable: plan.taxable,
        ...(addresses.get(plan.property_id) ?? {}),
      }))
    if (!rows.length) continue
    // A one-off makes exactly one visit, ever: once it has one (moved, done, skipped or cancelled) nothing is made again.
    if (plan.one_off) {
      const { data: anyVisit } = await db.from('work_orders').select('id').eq('service_plan_id', plan.id).eq('visit_step', SERVICE_STEP).limit(1)
      if ((anyVisit ?? []).length) continue
    }
    const { data, error } = await admin.rpc('service_plan_add_visits', {
      p_org_id: orgId,
      p_plan_id: plan.id,
      p_plan_updated_at: plan.updated_at,
      p_rows: rows,
    })
    if (error) throw error
    if (typeof data === 'number' && data > 0) created += data
  }
  return { created, resumed }
}

// ---------------------------------------------------------------------------------------------------------------------
// Visits: read, act, move
// ---------------------------------------------------------------------------------------------------------------------

export type VisitView = {
  id: string
  /** work_orders.estimated_hours; null = nobody set it. */
  estimatedHours?: number | null
  workOrderNumber: string | null
  planId: string
  planName: string
  status: string
  scheduledDate: string
  plannedDate: string
  moved: boolean
  trade: string
  customerId: string | null
  customerName: string | null
  /** The customer's phone, only when the reader asked (the schedule and Visits screens) and only while the visit is still to do. */
  customerPhone?: string | null
  propertyId: string | null
  address: string | null
  /** A builder's lot: its development and lot number. Both null for an ordinary property. */
  community?: string | null
  lot?: string | null
  lat: number | null
  lng: number | null
  /** Gate codes etc. `null` when the viewer may not see them. */
  accessNotes: string | null
  subId: string | null
  subName: string | null
  routePosition: number | null
  /** 'service' = the plan's own visit; otherwise a follow-on step's key (its label in `stepLabel`). */
  step: string
  stepLabel: string | null
  /** The recorded result of a follow-on step, and the options the plan gives that step (empty = none asked). */
  result: StepResultOption | null
  resultOptions: StepResultOption[]
  /** A staff person (the follow-on inspector), when the visit is a person's rather than a crew's. */
  userId: string | null
  userName: string | null
  skipReason: string | null
  notes: string | null
  completedAt: string | null
  /** What the office wrote for the crew (the plan's "Notes for the crew"). */
  officeNotes: string | null
  /** Package plans: the included services due on this visit's planned day (empty for an ordinary plan or a step visit). */
  services: string[]
  /** The services sold, with what the crew has checked (lib/visit-checklist.ts); empty for a follow-on step visit. */
  checklist: ChecklistItem[]
  photoCount: number
  /** Times this visit was pushed to a later day ("Rolled 3×"); 0 when never. */
  rolls: number
  /** Arrival window, company-zone wall-clock 'HH:MM' on `scheduledDate` (both or neither); null = any time (also before migration 202612220210). */
  arriveStart: string | null
  arriveEnd: string | null
  /** Marked Emergency (red badge, first in Not assigned). */
  emergency: boolean
  updatedAt: string
}

const VISIT_COLS =
  'id, work_order_number, service_plan_id, visit_step, step_result, status, scheduled_date, service_planned_date, trade, customer_id, property_id, assigned_sub_id, assigned_user_id, skip_reason, completion_notes, completed_at, updated_at, address, title, description, visit_checklist, stop_order, estimated_hours'

/** Visits on [from, to] (by the day they sit on), ordered by day, then the crew's stop number, then address. */
export type VisitFilter = {
  from: string
  to: string
  subId?: string | null
  userId?: string
  planId?: string
  customerId?: string
  ids?: string[]
  accessNotes: boolean
  /** Read the customer's phone too (the Visits board and the schedule, for people who may see visits). */
  customerPhone?: boolean
  /** `recordScopeOf(profile)`: a person limited to some work categories sees only visits of customers inside them, a closer only their own. Left out = everything. */
  scope?: CategoryScope
}

/** Rows `column in ids`, ≤ ID_CHUNK ids a request (a busy week's visits never make one huge URL). */
async function selectInChunks<T>(
  admin: SupabaseClient,
  orgId: string,
  table: string,
  cols: string,
  column: string,
  ids: string[],
  extra?: (q: any) => any
): Promise<T[]> {
  const out: T[] = []
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    let q = orgDb(admin, orgId)
      .from(table)
      .select(cols)
      .in(column, ids.slice(i, i + ID_CHUNK))
    if (extra) q = extra(q)
    const { data, error } = await q
    if (error) throw error
    out.push(...((data ?? []) as T[]))
  }
  return out
}

export const VISIT_PAGE_SIZE = 300

/** The ONE visit query shape (days, crew, person, plan, customer, ids): the Visits board's pages and the ticker's counts both build it. */
function visitQuery(admin: SupabaseClient, orgId: string, opts: Omit<VisitFilter, 'accessNotes' | 'customerPhone'>, cols: string, selectOpts?: { count: 'exact' }) {
  let q = orgDb(admin, orgId)
    .from('work_orders')
    .select(cols, selectOpts)
    .eq('work_order_type', SERVICE_VISIT_TYPE)
    .gte('scheduled_date', opts.from)
    .lte('scheduled_date', opts.to)
  if (opts.subId === null) q = q.is('assigned_sub_id', null)
  else if (opts.subId) q = q.eq('assigned_sub_id', opts.subId)
  if (opts.userId) q = q.eq('assigned_user_id', opts.userId)
  if (opts.planId) q = q.eq('service_plan_id', opts.planId)
  if (opts.customerId) q = q.eq('customer_id', opts.customerId)
  if (opts.ids) q = q.in('id', opts.ids)
  return q
}

/**
 * Every visit on [from, to] as a thin row (status, day, crew, person) for the ticker's counts: the same rows, with the same category
 * limit, that the Visits board lists (a limited person counts only visits of customers inside their categories). Throws on a read error
 * (the route answers 500 and the tiles show dashes, never a false 0); an unapplied migration reads as no visits.
 */
export async function loadVisitStatusRows(
  admin: SupabaseClient,
  orgId: string,
  opts: { from: string; to: string; scope?: CategoryScope }
): Promise<Array<{ id: string; status: string; scheduledDate: string; subId: string | null; userId: string | null; estimatedHours: number | null; trade: string | null; customerId: string | null }>> {
  type Raw = { id: string; status: string; scheduled_date: string; assigned_sub_id: string | null; assigned_user_id: string | null; customer_id: string | null; service_plan_id: string | null; estimated_hours: number | string | null; trade: string | null }
  const all: Raw[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await visitQuery(admin, orgId, opts, 'id, status, scheduled_date, assigned_sub_id, assigned_user_id, customer_id, service_plan_id, estimated_hours, trade')
      .order('scheduled_date')
      .order('id')
      .range(from, from + 999)
    if (error) {
      if (isServicePlansNotReadyError(error)) return []
      throw error
    }
    const rows = (data ?? []) as unknown as Raw[]
    all.push(...rows)
    if (rows.length < 1000) break
  }
  const seen = opts.scope ? await filterVisitsToScope(admin, orgId, opts.scope, all) : all
  return seen.map((r) => ({ id: r.id, status: r.status, scheduledDate: r.scheduled_date, subId: r.assigned_sub_id, userId: r.assigned_user_id, trade: r.trade ?? null, customerId: r.customer_id ?? null, estimatedHours: r.estimated_hours === null || r.estimated_hours === undefined || r.estimated_hours === '' ? null : Number.isFinite(Number(r.estimated_hours)) ? Number(r.estimated_hours) : null }))
}

/**
 * One page of visits on [from, to] (by the day they sit on), in day order — plus the total, so a screen can say
 * "300 of 1,240" and offer "Load more" instead of silently stopping. Within a page: day, stop number, address.
 */
export async function loadVisitsPage(
  admin: SupabaseClient,
  orgId: string,
  opts: VisitFilter & { offset?: number; limit?: number }
): Promise<{ visits: VisitView[]; total: number; hasMore: boolean }> {
  const limit = Math.min(Math.max(opts.limit ?? VISIT_PAGE_SIZE, 1), 1000)
  const offset = Math.max(opts.offset ?? 0, 0)
  // A fresh query per call: a builder is never reused across pages.
  const build = (cols: string, selectOpts?: { count: 'exact' }) => visitQuery(admin, orgId, opts, cols, selectOpts)
  if (opts.scope && !seesEveryRecord(opts.scope)) return loadScopedVisitsPage(admin, orgId, () => build(VISIT_SCOPE_COLS), opts.scope, offset, limit, opts.accessNotes, opts.customerPhone)
  const { data, error, count } = await build(VISIT_COLS, { count: 'exact' })
    .order('scheduled_date')
    .order('id')
    .range(offset, offset + limit - 1)
  if (error) {
    if (isServicePlansNotReadyError(error)) return { visits: [], total: 0, hasMore: false }
    throw error
  }
  const rows = (data ?? []) as Array<Record<string, unknown>>
  const total = typeof count === 'number' ? count : offset + rows.length
  return {
    visits: await viewsFor(admin, orgId, rows, opts.accessNotes, opts.customerPhone),
    total,
    hasMore: offset + rows.length < total,
  }
}

/**
 * A limited person's (or a closer's) page: the matching visits' ids + customers are read in day order, cut to the customers inside their
 * categories, and only then paged — so `total` and `hasMore` count what they can see. Fails closed on a read error.
 */
async function loadScopedVisitsPage(
  admin: SupabaseClient,
  orgId: string,
  makeQuery: () => any,
  scope: CategoryScope,
  offset: number,
  limit: number,
  accessNotes: boolean,
  customerPhone = false
): Promise<{ visits: VisitView[]; total: number; hasMore: boolean }> {
  const keep: string[] = []
  const all: VisitScopeRow[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await makeQuery().order('scheduled_date').order('id').range(from, from + 999)
    if (error) {
      if (isServicePlansNotReadyError(error)) return { visits: [], total: 0, hasMore: false }
      throw error
    }
    const rows = (data ?? []) as VisitScopeRow[]
    all.push(...rows)
    if (rows.length < 1000) break
  }
  const visible = await filterVisitsToScope(admin, orgId, scope, all)
  keep.push(...visible.map((r) => r.id))
  const pageIds = keep.slice(offset, offset + limit)
  const rows = pageIds.length
    ? (await selectInChunks<Record<string, unknown>>(admin, orgId, 'work_orders', VISIT_COLS, 'id', pageIds)).sort((a, b) => pageIds.indexOf(String(a.id)) - pageIds.indexOf(String(b.id)))
    : []
  return { visits: await viewsFor(admin, orgId, rows, accessNotes, customerPhone), total: keep.length, hasMore: offset + rows.length < keep.length }
}

/** Every visit matching the filter, page by page (small windows: today's list, one crew's day). Never silently capped. */
export async function loadVisits(admin: SupabaseClient, orgId: string, opts: VisitFilter): Promise<VisitView[]> {
  const out: VisitView[] = []
  for (let offset = 0; ; offset += VISIT_PAGE_SIZE) {
    const page = await loadVisitsPage(admin, orgId, {
      ...opts,
      offset,
      limit: VISIT_PAGE_SIZE,
    })
    out.push(...page.visits)
    if (!page.hasMore || page.visits.length === 0) break
  }
  return sortVisits(out)
}

async function viewsFor(admin: SupabaseClient, orgId: string, rows: Array<Record<string, unknown>>, accessNotes: boolean, customerPhone = false): Promise<VisitView[]> {
  if (rows.length === 0) return []
  const opts = { accessNotes }
  const ids = rows.map((r) => String(r.id))
  const uniq = (k: string) => Array.from(new Set(rows.map((r) => r[k]).filter((v): v is string => typeof v === 'string' && !!v)))
  const [plansData, custsData, propsData, subsData, photosData, usersData, rollCounts, times, lots] = await Promise.all([
    selectInChunks<{
      id: string
      name: string
      route_position: number | null
      steps: unknown
      service_lines: unknown
    }>(admin, orgId, 'service_plans', 'id, name, route_position, steps, service_lines', 'id', uniq('service_plan_id')),
    selectInChunks<{ id: string; name: string | null; phone?: string | null }>(admin, orgId, 'customers', customerPhone ? 'id, name, phone' : 'id, name', 'id', uniq('customer_id')),
    selectInChunks<{
      id: string
      address_text: string
      lat: unknown
      lng: unknown
      access_notes: string | null
    }>(admin, orgId, 'properties', 'id, address_text, lat, lng, access_notes', 'id', uniq('property_id')),
    selectInChunks<{ id: string; company_name: string | null }>(admin, orgId, 'sub_contractors', 'id, company_name', 'id', uniq('assigned_sub_id')),
    selectInChunks<{ work_order_id: string }>(admin, orgId, 'photos', 'work_order_id', 'work_order_id', ids, (q) => q.is('deleted_at', null)),
    selectInChunks<{ id: string; full_name: string | null }>(admin, orgId, 'users', 'id, full_name', 'id', uniq('assigned_user_id')),
    loadWorkOrderRollCounts(admin, orgId, ids),
    // Display only, never throws: a failed read = every visit "any time"; before the Emergency migration no visit is an emergency.
    loadVisitTimes(admin, orgId, ids),
    // Which of these properties are a builder's lot (null = the read failed: the visit shows its address, as before).
    loadLotsByProperty(admin, orgId, uniq('property_id')),
  ])
  const plans = { data: plansData }
  const includedBy = (await loadPlanIncluded(admin, orgId, uniq('service_plan_id')))?.lists ?? new Map<string, IncludedService[]>() // display only: a failed read shows no services; saves and "done" refuse (INCLUDED_UNREADABLE)
  const custs = { data: custsData }
  const props = { data: propsData }
  const subs = { data: subsData }
  const photos = { data: photosData }
  const users = { data: usersData }
  const userBy = new Map(((users.data ?? []) as Array<{ id: string; full_name: string | null }>).map((u) => [u.id, u.full_name]))
  const planBy = new Map(
    (
      (plans.data ?? []) as Array<{
        id: string
        name: string
        route_position: number | null
        steps: unknown
        service_lines: unknown
      }>
    ).map((p) => [p.id, { ...p, steps: readSteps(p.steps), lines: readServiceLines(p.service_lines), included: includedBy.get(p.id) ?? [] }])
  )
  const custBy = new Map(((custs.data ?? []) as Array<{ id: string; name: string | null }>).map((c) => [c.id, c.name]))
  const phoneBy = new Map(customerPhone ? custsData.map((c) => [c.id, c.phone ?? null]) : [])
  const propBy = new Map(
    (
      (props.data ?? []) as Array<{
        id: string
        address_text: string
        lat: unknown
        lng: unknown
        access_notes: string | null
      }>
    ).map((p) => [p.id, p])
  )
  const subBy = new Map(((subs.data ?? []) as Array<{ id: string; company_name: string | null }>).map((s) => [s.id, s.company_name]))
  const photoCount = new Map<string, number>()
  for (const p of (photos.data ?? []) as Array<{ work_order_id: string }>) photoCount.set(p.work_order_id, (photoCount.get(p.work_order_id) ?? 0) + 1)

  const views: VisitView[] = rows.map((r) => {
    const plan = planBy.get(String(r.service_plan_id))
    const prop = r.property_id ? propBy.get(String(r.property_id)) : undefined
    return {
      id: String(r.id),
      workOrderNumber: (r.work_order_number as string | null) ?? null,
      planId: String(r.service_plan_id),
      planName: plan?.name ?? String(r.title ?? ''),
      status: String(r.status),
      scheduledDate: String(r.scheduled_date),
      plannedDate: String(r.service_planned_date),
      moved: r.scheduled_date !== r.service_planned_date,
      trade: String(r.trade ?? ''),
      customerId: (r.customer_id as string | null) ?? null,
      customerName: r.customer_id ? (custBy.get(String(r.customer_id)) ?? null) : null,
      ...(customerPhone ? { customerPhone: r.customer_id ? (phoneBy.get(String(r.customer_id)) ?? null) : null } : {}),
      propertyId: (r.property_id as string | null) ?? null,
      address: prop?.address_text ?? (r.address as string | null) ?? null,
      community: (r.property_id ? lots?.get(String(r.property_id))?.community : null) ?? null,
      lot: (r.property_id ? lots?.get(String(r.property_id))?.lot : null) ?? null,
      lat: num(prop?.lat),
      lng: num(prop?.lng),
      accessNotes: opts.accessNotes ? (prop?.access_notes ?? null) : null,
      subId: (r.assigned_sub_id as string | null) ?? null,
      subName: r.assigned_sub_id ? (subBy.get(String(r.assigned_sub_id)) ?? null) : null,
      routePosition: (r.stop_order as number | null | undefined) ?? plan?.route_position ?? null,
      estimatedHours: num(r.estimated_hours),
      step: String(r.visit_step ?? SERVICE_STEP),
      ...(() => {
        const st = plan?.steps.find((x) => x.key === r.visit_step)
        const options = st?.results ?? []
        const key = (r.step_result as string | null) ?? null
        return {
          stepLabel: st?.label ?? (r.visit_step && r.visit_step !== SERVICE_STEP ? String(r.visit_step) : null),
          resultOptions: options,
          result: key
            ? (options.find((o) => o.key === key) ?? {
                key,
                label: key,
                tone: 'neutral' as const,
              })
            : null,
        }
      })(),
      userId: (r.assigned_user_id as string | null) ?? null,
      userName: r.assigned_user_id ? (userBy.get(String(r.assigned_user_id)) ?? null) : null,
      skipReason: (r.skip_reason as string | null) ?? null,
      notes: (r.completion_notes as string | null) ?? null,
      completedAt: (r.completed_at as string | null) ?? null,
      // What the office wrote for the crew, and the checklist from what was sold (still to do: the plan's lines as they are
      // now; finished: what was stored). A follow-on step visit (inspection) has no checklist.
      officeNotes: ((r.description as string | null) ?? '').trim() || null,
      services:
        !r.visit_step || r.visit_step === SERVICE_STEP
          ? // A finished package visit keeps what it was (the checklist stored when it was marked done), whatever the plan says now.
            r.status !== 'scheduled' && (plan?.included.length ?? 0) > 0 && readChecklist(r.visit_checklist).length > 0
            ? readChecklist(r.visit_checklist).map((c) => c.label)
            : servicesOnVisit(plan?.included ?? [], String(r.service_planned_date))
          : [],
      checklist: !r.visit_step || r.visit_step === SERVICE_STEP ? visitChecklist(visitLines(plan?.lines ?? [], plan?.included ?? [], String(r.service_planned_date)), readChecklist(r.visit_checklist), r.status === 'scheduled') : [],
      photoCount: photoCount.get(String(r.id)) ?? 0,
      rolls: rollCounts.get(String(r.id)) ?? 0,
      ...(times.by.get(String(r.id)) ?? NO_VISIT_TIME),
      updatedAt: String(r.updated_at ?? ''),
    }
  })
  return sortVisits(views)
}

/** Package services due on a visit's planned day, by name. */
export function servicesOnVisit(included: readonly IncludedService[], plannedDate: string): string[] {
  return servicesDueOn(included, plannedDate).map((s) => s.name)
}

/** A visit's checklist lines: a package visit lists the services due that day, any other plan its own lines. */
export function visitLines(lines: string[], included: readonly IncludedService[], plannedDate: string): string[] {
  const due = servicesOnVisit(included, plannedDate)
  return included.length && due.length ? due : lines
}

/** Day, then stop number (unnumbered last), then address. */
export function sortVisits<T extends Pick<VisitView, 'scheduledDate' | 'routePosition' | 'address' | 'id'>>(v: T[]): T[] {
  return [...v].sort(
    (a, b) =>
      a.scheduledDate.localeCompare(b.scheduledDate) ||
      (a.routePosition ?? 10_000) - (b.routePosition ?? 10_000) ||
      (a.address ?? '').localeCompare(b.address ?? '') ||
      a.id.localeCompare(b.id)
  )
}

/**
 * A one-off visit is a plan that makes one visit, so when the visit moves the plan's start and end move with it: otherwise
 * the plan ends on the old day (the nightly end sweep) and the visit drops off the customer's "upcoming one-off visits" list
 * before it is done. The visit's planned slot follows too, and the generator never makes a second visit for a one-off.
 * Recurring plans are untouched (a moved visit keeps its planned slot so the generator never puts it back).
 */
export async function syncOneOffPlansAfterMove(admin: SupabaseClient, orgId: string, visitIds: string[]): Promise<string[]> {
  const errors: string[] = []
  if (!visitIds.length) return errors
  const db = orgDb(admin, orgId)
  for (let i = 0; i < visitIds.length; i += 200) {
    const { data: wos, error: wErr } = await db
      .from('work_orders')
      .select('id, service_plan_id, scheduled_date, status')
      .in('id', visitIds.slice(i, i + 200))
      .eq('work_order_type', SERVICE_VISIT_TYPE)
      .eq('visit_step', SERVICE_STEP)
    if (wErr) {
      errors.push('Could not read the moved visits')
      continue
    }
    const rows = ((wos ?? []) as Array<{ id: string; service_plan_id: string | null; scheduled_date: string | null; status: string }>).filter((r) => r.service_plan_id && r.scheduled_date && r.status === 'scheduled')
    if (!rows.length) continue
    const states = await oneOffMoveStates(admin, orgId, rows.map((r) => r.service_plan_id as string))
    for (const r of rows) {
      const st = states.get(r.service_plan_id as string)
      if (!st || st.kind === 'recurring') continue
      const day = r.scheduled_date as string
      if (st.kind === 'blocked') {
        errors.push(`The plan for this visit is ${st.status} — the visit moved but the plan was left as it is`)
        continue
      }
      // One update carries the dates and (only for a plan the nightly sweep ended) the reactivation.
      const patch: Record<string, unknown> = { start_date: day, end_date: day }
      if (st.kind === 'reactivate') Object.assign(patch, { status: 'active', ended_at: null, paused_until: null })
      const { data: upd, error: pErr } = await db.from('service_plans').update(patch).eq('id', r.service_plan_id as string).eq('status', st.status).select('id')
      if (pErr || !(upd ?? []).length) {
        errors.push('The visit moved but its plan could not be updated — check the plan')
        continue
      }
      if (st.kind === 'reactivate')
        await writeChange(admin, orgId, {
          plan_id: r.service_plan_id as string,
          action: 'auto_resumed',
          changed_by: null,
          changes: [{ field: 'status', label: PLAN_FIELD_LABELS.status, old: 'ended', new: 'active' }],
        })
      const { error: vErr } = await db.from('work_orders').update({ service_planned_date: day }).eq('id', r.id)
      if (vErr) errors.push('The visit moved but its planned slot could not be updated')
    }
  }
  return errors
}

type OneOffMoveState = { kind: 'recurring' } | { kind: 'ok'; status: string } | { kind: 'reactivate'; status: string } | { kind: 'blocked'; status: string }

/**
 * Per plan: may a moved visit pull its one-off plan along? Active: yes. Ended by the nightly sweep (latest history row is
 * auto_ended): yes, and the plan comes back. Ended or paused by a person: no (blocked). Recurring: not touched.
 */
async function oneOffMoveStates(admin: SupabaseClient, orgId: string, planIds: string[]): Promise<Map<string, OneOffMoveState>> {
  const db = orgDb(admin, orgId)
  const out = new Map<string, OneOffMoveState>()
  const ids = Array.from(new Set(planIds))
  for (let i = 0; i < ids.length; i += 200) {
    const slice = ids.slice(i, i + 200)
    const { data: plans } = await db.from('service_plans').select('id, one_off, status').in('id', slice)
    const list = (plans ?? []) as Array<{ id: string; one_off: boolean | null; status: string }>
    const ended = list.filter((p) => p.one_off && p.status === 'ended').map((p) => p.id)
    // Unreadable history = not known to be the sweep's: the move is refused, as before.
    const last = ended.length ? await lastPlanActions(admin, orgId, ended).catch(() => new Map<string, string>()) : new Map<string, string>()
    for (const p of list) {
      if (!p.one_off) out.set(p.id, { kind: 'recurring' })
      else if (p.status === 'active') out.set(p.id, { kind: 'ok', status: p.status })
      else if (p.status === 'ended' && last.get(p.id) === 'auto_ended') out.set(p.id, { kind: 'reactivate', status: p.status })
      else out.set(p.id, { kind: 'blocked', status: p.status })
    }
  }
  return out
}

/** Each plan's newest history action, skipping rows about a visit's crew or arrival time (they say nothing about how a plan ended). Read errors throw. */
async function lastPlanActions(admin: SupabaseClient, orgId: string, planIds: string[]): Promise<Map<string, string>> {
  const { data, error } = await orgDb(admin, orgId).from('service_plan_changes').select('plan_id, action, changed_at, changes').in('plan_id', planIds).order('changed_at', { ascending: false }).limit(2000)
  if (error) throw new Error(`plan history: ${error.message}`)
  const last = new Map<string, string>()
  for (const c of (data ?? []) as Array<{ plan_id: string; action: string; changes?: FieldChange[] | null }>) {
    if (!last.has(c.plan_id) && !VISIT_HISTORY_FIELDS.has(c.changes?.[0]?.field ?? '')) last.set(c.plan_id, c.action)
  }
  return last
}

/**
 * Who ended an ended plan: its newest `ended` / `auto_ended` history row; every other row is ignored. `unclear` = there is none (it was
 * never written): not proof that anybody cancelled. Read errors throw.
 */
export async function planEndedBy(admin: SupabaseClient, orgId: string, planId: string): Promise<'person' | 'sweep' | 'unclear'> {
  const { data, error } = await orgDb(admin, orgId).from('service_plan_changes').select('action, changed_at').eq('plan_id', planId).in('action', ['ended', 'auto_ended']).order('changed_at', { ascending: false }).limit(1)
  if (error) throw new Error(`plan history: ${error.message}`)
  const action = ((data ?? []) as Array<{ action: string }>)[0]?.action
  return action === 'ended' ? 'person' : action === 'auto_ended' ? 'sweep' : 'unclear'
}

export type VisitActResult = { ok: true } | { ok: false; status: 400 | 404 | 409 | 503; error: string }

/**
 * One visit action (done, skip, reopen, move, assign). `onlySubId` limits it to one crew's visits (the crew phone link).
 * Optimistic: only if nobody changed the visit since it was read.
 */
export async function applyVisitAction(
  admin: SupabaseClient,
  orgId: string,
  visitId: string,
  a: VisitAction,
  by: { userId: string | null; subId: string | null; /** The signed-in crew member behind a crew's own change (not pushed about it). */ crewUserId?: string | null },
  opts: { onlySubId?: string; now?: Date; /** 'roll' when the one-tap button made this move (default: a plain move). */ moveKind?: MoveKind; /** One-tap roll: only act while the visit is still scheduled on this day, else 409 "Already moved". */ expectFrom?: string; /** The Schedule's Undo: only while the visit is still on this crew (null = no crew), else 409 "Already moved". */ expectSubId?: string | null; /** When Done / Skip was TAPPED (a crew phone tap sent late from its offline queue; already clamped by `resolveTapTime`). Stamps completed_at / skipped_at only. */ tappedAt?: Date } = {}
): Promise<VisitActResult> {
  const db = orgDb(admin, orgId)
  let q = db
    .from('work_orders')
    .select('id, status, scheduled_date, updated_at, visit_step, service_plan_id, service_planned_date, visit_checklist, assigned_sub_id')
    .eq('id', visitId)
    .eq('work_order_type', SERVICE_VISIT_TYPE)
  if (opts.onlySubId) q = q.eq('assigned_sub_id', opts.onlySubId)
  const { data: row } = await q.maybeSingle()
  if (!row) return { ok: false, status: 404, error: 'Visit not found' }
  const r = row as {
    id: string
    status: string
    scheduled_date: string | null
    updated_at: string
    visit_step: string | null
    service_plan_id: string
    service_planned_date: string
    visit_checklist: unknown
    assigned_sub_id?: string | null
  }
  if (a.action === 'assign' && a.subId) {
    const { data: sub } = await db.from('sub_contractors').select('id').eq('id', a.subId).maybeSingle()
    if (!sub) return { ok: false, status: 400, error: 'Pick one of your crews' }
  }
  // Done on an UNASSIGNED visit (office only: crew links never see one) may name who did it; it is assigned in the same save. A door soft
  // wash REQUIRES it (owner, 2026-12-20): the sub's 50% is decided on the crew the wash is done on, so it must never be done on nobody.
  let doneCrew: string | null = null
  if (a.action === 'done' && !r.assigned_sub_id && !opts.onlySubId) {
    if (a.subId) {
      const { data: sub } = await db.from('sub_contractors').select('id').eq('id', a.subId).maybeSingle()
      if (!sub) return { ok: false, status: 400, error: 'Pick one of your crews' }
      doneCrew = a.subId
    } else {
      let softWash = false
      try {
        const [{ loadOrgFeatures }, { isSoftWashPlan }] = await Promise.all([import('@/lib/org-features'), import('@/lib/soft-wash-money')])
        softWash = (await loadOrgFeatures(admin, orgId)).softWash && (await isSoftWashPlan(admin, orgId, r.service_plan_id))
      } catch (e) {
        console.error('[service-plans] soft wash check failed', visitId, e)
        return { ok: false, status: 503, error: 'Could not check this visit. Try again.' }
      }
      if (softWash) return { ok: false, status: 409, error: PICK_CREW_FOR_DONE }
    }
  }
  // A billed visit stays done: reopening it would leave an invoice charging for a visit that isn't done.
  if (a.action === 'reopen' && r.status === 'completed') {
    const { visitInvoiceNumber, voidDraftInvoiceForReopen } = await import('@/lib/service-billing-db')
    const invoiceNumber = await visitInvoiceNumber(admin, orgId, visitId)
    if (invoiceNumber && (await voidDraftInvoiceForReopen(admin, orgId, visitId))) {
      // its only invoice was a plain draft for this visit: voided ("Visit reopened"); the DB guard still protects the reopen itself
    } else if (invoiceNumber) return { ok: false, status: 409, error: `This visit is on invoice ${invoiceNumber} — void that invoice first` }
  }
  // A follow-on step's result options come from the plan (its own copy of the template's steps).
  let results: string[] = []
  if ((r.visit_step ?? SERVICE_STEP) !== SERVICE_STEP && a.action === 'done') {
    const plan = await loadServicePlan(admin, orgId, r.service_plan_id)
    results = stepResultKeys(plan?.steps ?? [], r.visit_step)
  }
  if (a.action === 'move' && opts.expectFrom && (r.status !== 'scheduled' || r.scheduled_date !== opts.expectFrom)) return { ok: false, status: 409, error: 'Already moved' }
  if (opts.expectSubId !== undefined && (r.assigned_sub_id ?? null) !== opts.expectSubId) return { ok: false, status: 409, error: 'Already moved' }
  if (a.action === 'assign' && opts.expectFrom && r.scheduled_date !== opts.expectFrom) return { ok: false, status: 409, error: 'Already moved' }
  if (a.action === 'move') {
    const st = (await oneOffMoveStates(admin, orgId, [r.service_plan_id])).get(r.service_plan_id)
    if (st?.kind === 'blocked') return { ok: false, status: 409, error: `This one-time plan is ${st.status} — resume or re-open the plan before moving its visit` }
  }
  // Arrival window + Emergency (Service trades, 2026-12-22): cleaned against the visit's own day in the company zone (DST, already
  // over); refused until the database update is in. Nothing changed = nothing written, so a double tap writes once and alerts once.
  let timeBefore: VisitTime | null = null
  let timeToday: string | null = null
  let timeEmergencyMissing = false
  if (a.action === 'time') {
    if (r.status !== 'scheduled') return { ok: false, status: 400, error: 'Only a scheduled visit can change its arrival time' }
    const read = await loadVisitTimes(admin, orgId, [visitId])
    if (a.emergency && !read.emergencyReady) return { ok: false, status: 503, error: EMERGENCY_NOT_READY }
    timeEmergencyMissing = !read.emergencyReady
    if (read.failed) return { ok: false, status: 503, error: 'Could not read this visit. Try again.' }
    timeBefore = read.by.get(visitId) ?? NO_VISIT_TIME
    const timeZone = await loadOrgTimeZone(admin, orgId)
    const at = opts.now ?? new Date()
    timeToday = ymdInZone(at, timeZone)
    const clean = cleanVisitTime({ start: a.arriveStart, end: a.arriveEnd, emergency: a.emergency }, r.scheduled_date ?? r.service_planned_date, timeZone, at, timeBefore)
    if (!clean.ok) return { ok: false, status: 400, error: clean.error }
    if (sameVisitTime(clean.value, timeBefore)) return { ok: true }
    a = { action: 'time', ...clean.value }
  }
  const patch = visitPatch({ ...r, results }, a, by, (a.action === 'done' || a.action === 'skip' ? opts.tappedAt : undefined) ?? opts.now ?? new Date())
  if ('error' in patch) return { ok: false, status: 400, error: patch.error as string }
  if (doneCrew) (patch as Record<string, unknown>).assigned_sub_id = doneCrew
  // Before the Emergency migration a window still saves; the flag column is left out of the write (asking for it was refused above).
  if (a.action === 'time' && timeEmergencyMissing) delete (patch as Record<string, unknown>).emergency
  // Done: keep the whole list as it stood (checked AND not), in the same save, so the office sees what was left undone and a
  // later plan edit cannot rewrite what this visit was.
  if (a.action === 'done' && (r.visit_step ?? SERVICE_STEP) === SERVICE_STEP) {
    const plan = await loadServicePlan(admin, orgId, r.service_plan_id)
    if (plan?.included_unreadable) return { ok: false, status: 503, error: INCLUDED_UNREADABLE }
    const list = visitChecklist(visitLines(plan?.service_lines ?? [], plan?.included_services ?? [], r.service_planned_date), readChecklist(r.visit_checklist), true)
    if (list.length > 0) (patch as Record<string, unknown>).visit_checklist = list
  }
  let upd = db.from('work_orders').update(patch).eq('id', visitId).eq('updated_at', r.updated_at)
  if (a.action === 'move' && opts.expectFrom) upd = upd.eq('scheduled_date', opts.expectFrom).eq('status', 'scheduled')
  if (a.action === 'assign' && opts.expectFrom) upd = upd.eq('scheduled_date', opts.expectFrom)
  if (opts.expectSubId !== undefined) upd = opts.expectSubId === null ? upd.is('assigned_sub_id', null) : upd.eq('assigned_sub_id', opts.expectSubId)
  const { data: updated, error } = await upd.select('id')
  // 23514 from work_orders_billed_visit_guard: billed between the check above and this save (same lock as billing).
  if (error) return { ok: false, status: 409, error: error.code === '23514' ? 'This visit is on an invoice — void that invoice first' : 'Could not save' }
  if (!updated || updated.length === 0)
    return {
      ok: false,
      status: 409,
      error: 'Someone just changed this visit — refresh and try again',
    }
  if (a.action === 'done') {
    // The visit stands even if the follow-on can't be made; ops sees the missing step on the Visits list.
    await createFollowUpVisit(admin, orgId, r, opts.now ?? new Date()).catch((e) => console.error('[service-plans] follow-up failed', visitId, e))
    // The customer's "done" email (only when the company turned it on; sent ~15 min later so a mis-tap can be reopened).
    try {
      const { queueVisitDone } = await import('@/lib/customer-messages-db')
      await queueVisitDone(admin, orgId, visitId, opts.now ?? new Date())
    } catch (e) {
      console.error('[service-plans] queue done message failed', visitId, e)
    }
    // Auto draft invoice (owner setting, default off). Never blocks or undoes the completion; a draft only, never sent.
    try {
      const { autoDraftInvoiceForVisit } = await import('@/lib/service-billing-db')
      await autoDraftInvoiceForVisit(admin, orgId, visitId, by.userId, opts.now ?? new Date())
    } catch (e) {
      console.error('[service-plans] auto draft invoice failed', visitId, e)
    }
    // Door soft wash (switch softWash): the sub's share + the pay link email, once per visit. Never blocks the completion.
    try {
      const { onSoftWashVisitDone } = await import('@/lib/soft-wash-money')
      await onSoftWashVisitDone(admin, orgId, visitId, by.userId, opts.now ?? new Date())
    } catch (e) {
      console.error('[service-plans] soft wash done step failed', visitId, e)
    }
  }
  // Every move / crew change goes through the one notify path, whoever made it (a person, a crew's own roll, the nightly run).
  if (a.action === 'move' || a.action === 'assign') {
    try {
      const { notifyScheduleChange } = await import('@/lib/schedule-notices')
      await notifyScheduleChange(admin, orgId, by.userId ?? by.crewUserId ?? null, { workOrderId: visitId, fromCrew: r.assigned_sub_id ?? null, fromDay: r.scheduled_date, toCrew: a.action === 'assign' ? a.subId : (r.assigned_sub_id ?? null), toDay: a.action === 'move' ? a.date : r.scheduled_date, bySubId: by.userId ? null : (by.subId ?? null) }, opts.now ?? new Date())
    } catch (e) {
      console.error('[service-plans] crew alert failed', visitId, e)
    }
  }
  if (a.action === 'time' && timeBefore) {
    await recordVisitTimeChange(admin, orgId, { planId: r.service_plan_id, day: r.scheduled_date, from: timeBefore, to: { arriveStart: a.arriveStart, arriveEnd: a.arriveEnd, emergency: a.emergency }, userId: by.userId })
    // Emergency booked for TODAY on a crew: its lead hears now (the crew-lead alert writer, coalesced). Only when the flag turns on.
    if (a.emergency && !timeBefore.emergency && r.scheduled_date === timeToday && r.assigned_sub_id && by.userId) {
      try {
        const { notifyScheduleChange } = await import('@/lib/schedule-notices')
        await notifyScheduleChange(admin, orgId, by.userId, { workOrderId: visitId, fromCrew: r.assigned_sub_id, fromDay: r.scheduled_date, toCrew: r.assigned_sub_id, toDay: r.scheduled_date, emergency: true }, opts.now ?? new Date())
      } catch (e) {
        console.error('[service-plans] emergency alert failed', visitId, e)
      }
    }
  }
  if (a.action === 'assign' && (r.assigned_sub_id ?? null) !== a.subId) {
    await recordVisitCrewChange(admin, orgId, { planId: r.service_plan_id, day: r.scheduled_date, from: r.assigned_sub_id ?? null, to: a.subId, userId: by.userId })
  }
  if (a.action === 'move') {
    await recordWorkOrderMoves(admin, orgId, [{ workOrderId: visitId, from: r.scheduled_date, to: a.date, reason: a.reason ?? null, kind: opts.moveKind ?? 'move', userId: by.userId, subId: by.subId }])
    const errs = await syncOneOffPlansAfterMove(admin, orgId, [visitId])
    if (errs.length) return { ok: false, status: 409, error: errs[0] }
  }
  return { ok: true }
}

/** The plan-history field of a visit's crew change. It is history only: plan-status readers skip it. */
export const VISIT_CREW_FIELD = 'visit_crew'
/** The plan-history field of a visit's arrival window / Emergency change. History only, like the crew change. */
export const VISIT_TIME_FIELD = 'visit_time'
const VISIT_HISTORY_FIELDS = new Set<string>([VISIT_CREW_FIELD, VISIT_TIME_FIELD])

/** Who changed a visit's arrival window / Emergency flag, in the plan's history. Best-effort: never fails or undoes the change. */
async function recordVisitTimeChange(admin: SupabaseClient, orgId: string, c: { planId: string; day: string | null; from: VisitTime; to: VisitTime; userId: string | null }): Promise<void> {
  try {
    await writeChange(admin, orgId, {
      plan_id: c.planId,
      action: 'updated',
      changed_by: c.userId,
      changes: [{ field: VISIT_TIME_FIELD, label: c.day ? `Arrival for the ${c.day} visit` : 'Visit arrival', old: visitTimeHistoryText(c.from), new: visitTimeHistoryText(c.to) }],
    })
  } catch (e) {
    console.error('[service-plans] visit time history failed', e)
  }
}

/** Who moved a visit from which crew to which, in the plan's history. Best-effort: never fails or undoes the change. */
async function recordVisitCrewChange(
  admin: SupabaseClient,
  orgId: string,
  c: { planId: string; day: string | null; from: string | null; to: string | null; userId: string | null }
): Promise<void> {
  try {
    const ids = [c.from, c.to].filter((x): x is string => !!x)
    const { data } = ids.length ? await orgDb(admin, orgId).from('sub_contractors').select('id, company_name').in('id', ids) : { data: [] }
    const names = new Map(((data ?? []) as Array<{ id: string; company_name: string | null }>).map((s) => [s.id, s.company_name]))
    const name = (id: string | null) => (id ? (names.get(id) ?? 'Another crew') : 'No crew')
    await writeChange(admin, orgId, {
      plan_id: c.planId,
      action: 'updated',
      changed_by: c.userId,
      changes: [{ field: VISIT_CREW_FIELD, label: c.day ? `Crew for the ${c.day} visit` : 'Visit crew', old: name(c.from), new: name(c.to) }],
    })
  } catch (e) {
    console.error('[service-plans] visit crew history failed', e)
  }
}

/** After a visit is done: the plan's next step (e.g. the inspector's visit after a cleaning), once per slot and step. */
async function createFollowUpVisit(
  admin: SupabaseClient,
  orgId: string,
  parent: {
    id: string
    visit_step: string | null
    service_plan_id: string
    service_planned_date: string
  },
  now: Date
): Promise<void> {
  const plan = await loadServicePlan(admin, orgId, parent.service_plan_id)
  if (!plan) return
  const today = ymdInZone(now, await loadOrgTimeZone(admin, orgId))
  const f = followUpVisitFields(plan.steps, parent, today)
  if (!f) return
  const { title_suffix, ...fields } = f
  const addr = await propertyAddressFields(admin, orgId, [plan.property_id])
  const { error } = await admin.rpc('service_plan_add_visits', {
    p_org_id: orgId,
    p_plan_id: plan.id,
    p_plan_updated_at: null,
    p_rows: [
      {
        ...fields,
        title: `${plan.name} — ${title_suffix}`,
        price: null,
        taxable: false,
        ...(addr.get(plan.property_id) ?? {}),
      },
    ],
  })
  if (error) throw error
}

/** One query for "which visits does this shift touch": scheduled service visits on [from, to], one crew's / unassigned / all. */
async function selectShiftVisits(admin: SupabaseClient, orgId: string, s: BulkShift) {
  const db = orgDb(admin, orgId)
  let q = db
    .from('work_orders')
    .select('id, scheduled_date, title, address, assigned_sub_id, customer_id, service_plan_id')
    .eq('work_order_type', SERVICE_VISIT_TYPE)
    .eq('status', 'scheduled')
    .gte('scheduled_date', s.from)
    .lte('scheduled_date', s.to)
  if (s.subId === null) q = q.is('assigned_sub_id', null)
  else if (s.subId !== 'all') q = q.eq('assigned_sub_id', s.subId)
  const { data, error } = await q.order('scheduled_date').order('id').limit(5000)
  if (error) throw error
  const all = (data ?? []) as Array<{ id: string; scheduled_date: string; title: string | null; address: string | null; assigned_sub_id: string | null; customer_id: string | null; service_plan_id: string | null }>
  // A one-time plan a person ended or paused keeps its visit where it is (the single-visit move refuses it too).
  const states = await oneOffMoveStates(admin, orgId, all.map((r) => r.service_plan_id).filter((x): x is string => !!x))
  return all.filter((r) => !(r.service_plan_id && states.get(r.service_plan_id)?.kind === 'blocked'))
}

export type ShiftPreview = {
  /** Fingerprint of the exact visits that would move (ids, order-free). The move must send it back: a different set = refused. */
  selectionKey: string
  /** Visits that will move (scheduled only). */
  count: number
  /** Where they land: new day → how many. */
  landing: Array<{ day: string; count: number }>
  /** First visits, for the "is this right?" glance (staff screen: customer + address are fine). */
  sample: Array<{ id: string; from: string; to: string; what: string; customer: string | null; crew: string | null }>
  /** Visits in the same days and crew that stay put: done / skipped (history) — billed visits are always done. */
  staying: { done: number; skipped: number }
  /** Visits that would land before today: the shift is refused while any would. */
  intoPast: number
}

/** Order-free fingerprint of a set of visit ids (the preview's selection == the move's selection). */
export function shiftSelectionKey(ids: readonly string[]): string {
  return createHash('sha256').update([...ids].sort().join(',')).digest('hex').slice(0, 32)
}

/**
 * Preview of the rain / hurricane button — the SAME selection the move uses, so what you see is what moves. Writes nothing.
 */
export async function previewBulkShift(admin: SupabaseClient, orgId: string, s: BulkShift, now = new Date()): Promise<ShiftPreview> {
  const db = orgDb(admin, orgId)
  const today = ymdInZone(now, await loadOrgTimeZone(admin, orgId))
  const rows = await selectShiftVisits(admin, orgId, s)
  const landing = new Map<string, number>()
  for (const r of rows) {
    const to = addDaysYmd(r.scheduled_date, s.days)
    landing.set(to, (landing.get(to) ?? 0) + 1)
  }
  const head = rows.slice(0, 8)
  const crewIds = Array.from(new Set(head.map((r) => r.assigned_sub_id).filter((x): x is string => !!x)))
  const custIds = Array.from(new Set(head.map((r) => r.customer_id).filter((x): x is string => !!x)))
  const [crews, custs] = await Promise.all([
    crewIds.length ? db.from('sub_contractors').select('id, company_name').in('id', crewIds) : Promise.resolve({ data: [] as unknown[] }),
    custIds.length ? db.from('customers').select('id, name').in('id', custIds) : Promise.resolve({ data: [] as unknown[] }),
  ])
  const crewName = new Map(((crews.data ?? []) as Array<{ id: string; company_name: string | null }>).map((c) => [c.id, c.company_name ?? 'Crew']))
  const custName = new Map(((custs.data ?? []) as Array<{ id: string; name: string | null }>).map((c) => [c.id, c.name ?? 'Customer']))
  const closed = async (status: 'completed' | 'skipped') => {
    let q = db
      .from('work_orders')
      .select('id', { count: 'exact', head: true })
      .eq('work_order_type', SERVICE_VISIT_TYPE)
      .eq('status', status)
      .gte('scheduled_date', s.from)
      .lte('scheduled_date', s.to)
    if (s.subId === null) q = q.is('assigned_sub_id', null)
    else if (s.subId !== 'all') q = q.eq('assigned_sub_id', s.subId)
    const { count, error } = await q
    if (error) throw error
    return count ?? 0
  }
  const [done, skipped] = await Promise.all([closed('completed'), closed('skipped')])
  return {
    selectionKey: shiftSelectionKey(rows.map((r) => r.id)),
    count: rows.length,
    landing: Array.from(landing.entries()).sort(([a], [b]) => a.localeCompare(b)).map(([day, count]) => ({ day, count })),
    sample: head.map((r) => ({ id: r.id, from: r.scheduled_date, to: addDaysYmd(r.scheduled_date, s.days), what: r.title ?? 'Visit', customer: r.customer_id ? custName.get(r.customer_id) ?? null : null, crew: r.assigned_sub_id ? crewName.get(r.assigned_sub_id) ?? null : null })),
    staying: { done, skipped },
    intoPast: rows.filter((r) => addDaysYmd(r.scheduled_date, s.days) < today).length,
  }
}

/**
 * The rain / hurricane button: move every SCHEDULED visit sitting on [from, to] (optionally one crew's, or the
 * unassigned ones) by `days`. Done / skipped visits (and so every billed visit) stay where they happened. The planned slot
 * is unchanged, so the generator never puts a moved visit back. The patch is the single "move" rule (visitPatch). Crew
 * phone links and customer reminders read scheduled_date, so they follow with no extra write.
 * `expectKey` (the preview's selectionKey) refuses the move when the exact set of visits has changed since — preview again.
 * A move that would put a visit before today is refused. Returns how many moved.
 */
export async function bulkShiftVisits(
  admin: SupabaseClient,
  orgId: string,
  s: BulkShift,
  opts: { expectKey?: string; now?: Date; /** Who pressed the button, and optionally why — for the move log (a rain shift is history, never counted as a roll). */ userId?: string | null; reason?: RollReason | null } = {}
): Promise<{ moved: number } | { error: string; status: 409 | 400 }> {
  const db = orgDb(admin, orgId)
  const now = opts.now ?? new Date()
  const rows = await selectShiftVisits(admin, orgId, s)
  if (opts.expectKey !== undefined && shiftSelectionKey(rows.map((r) => r.id)) !== opts.expectKey)
    return { error: 'The visits on those days changed since the preview — preview again', status: 409 }
  const today = ymdInZone(now, await loadOrgTimeZone(admin, orgId))
  if (rows.some((r) => addDaysYmd(r.scheduled_date, s.days) < today)) return { error: 'That would move visits to a day that already passed', status: 400 }
  const byDay = new Map<string, string[]>()
  for (const r of rows) byDay.set(r.scheduled_date, [...(byDay.get(r.scheduled_date) ?? []), r.id])
  let moved = 0
  const syncErrors: string[] = []
  // One update per source day. Every row in it moves to the same new day; status re-checked at write time.
  for (const [day, ids] of Array.from(byDay.entries())) {
    const to = addDaysYmd(day, s.days)
    const patch = visitPatch({ status: 'scheduled', scheduled_date: day }, { action: 'move', date: to }, { userId: null, subId: null }, now)
    if ('error' in patch) return { error: patch.error as string, status: 400 }
    for (let i = 0; i < ids.length; i += 200) {
      const { data: done, error: uErr } = await db
        .from('work_orders')
        .update(patch)
        .in('id', ids.slice(i, i + 200))
        .eq('status', 'scheduled')
        .eq('scheduled_date', day)
        .select('id, assigned_sub_id')
      if (uErr) throw uErr
      moved += (done ?? []).length
      // A rain shift is a schedule change too: the one notify path, per visit that really moved.
      const { notifyScheduleChange } = await import('@/lib/schedule-notices')
      for (const d of (done ?? []) as Array<{ id: string; assigned_sub_id?: string | null }>) {
        await notifyScheduleChange(admin, orgId, opts.userId ?? null, { workOrderId: d.id, fromCrew: d.assigned_sub_id ?? null, fromDay: day, toCrew: d.assigned_sub_id ?? null, toDay: to }, now)
      }
      await recordWorkOrderMoves(
        admin,
        orgId,
        ((done ?? []) as Array<{ id: string }>).map((d) => ({ workOrderId: d.id, from: day, to, reason: opts.reason ?? null, kind: 'shift' as const, userId: opts.userId ?? null }))
      )
      syncErrors.push(...(await syncOneOffPlansAfterMove(admin, orgId, ((done ?? []) as Array<{ id: string }>).map((d) => d.id))))
    }
  }
  if (syncErrors.length) return { error: `Moved ${moved} visits, but ${syncErrors.length} one-time plan update(s) failed: ${syncErrors[0]}`, status: 409 }
  return { moved }
}

// ---------------------------------------------------------------------------------------------------------------------
// Crew phone link (/crew/day/<token>)
// ---------------------------------------------------------------------------------------------------------------------

const CREW_DAY_TOKEN_RE = /^[A-Za-z0-9_-]{32,64}$/

export function newCrewDayToken(): string {
  const bytes = new Uint8Array(24)
  crypto.getRandomValues(bytes)
  return Buffer.from(bytes).toString('base64url')
}

export type CrewDay = { orgId: string; subId: string; crewName: string; /** The signed-in crew lead (`me.` link only); a shared crew link has no person. */ userId?: string }

/** `me.<crew uuid>` (MY_DAY_TOKEN_PREFIX, lib/service-plans.ts). */
const MY_DAY_TOKEN_RE = /^me\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i

/**
 * `me.<crew id>`: only for the signed-in person (active user, this company address — lib/auth.ts) who is a LEAD of that
 * active crew in their own company. Every other case is null (no session, a member who is not lead, another crew's or
 * another company's crew, a turned-off crew). No crew_day_links row is read, made or replaced.
 */
async function resolveMyDayCrew(admin: SupabaseClient, subId: string): Promise<CrewDay | null> {
  let orgId: string
  let userId: string
  try {
    const { getAuthContext } = await import('@/lib/auth')
    const auth = await getAuthContext()
    if (!auth || auth.profile.active === false) return null
    orgId = auth.profile.org_id
    userId = auth.profile.id
  } catch {
    // Company lookup down, a support write refused, no request scope: no crew.
    return null
  }
  if (!orgId || !userId) return null
  const db = orgDb(admin, orgId)
  const { data: member, error } = await db.from('crew_members').select('sub_id').eq('sub_id', subId).eq('user_id', userId).eq('is_lead', true).maybeSingle()
  if (error || !member) return null
  const { data: sub } = await db.from('sub_contractors').select('id, company_name, active').eq('id', subId).maybeSingle()
  const s = sub as { id: string; company_name: string | null; active: boolean | null } | null
  if (!s || s.active === false) return null
  return { orgId, subId: s.id, crewName: s.company_name ?? 'Crew', userId }
}

/** Who a crew phone link belongs to, or null (bad or rotated token, or a crew that was turned off). */
export async function resolveCrewDay(admin: SupabaseClient, token: string, now = new Date()): Promise<CrewDay | null> {
  if (typeof token !== 'string') return null
  const mine = MY_DAY_TOKEN_RE.exec(token)
  if (mine) return resolveMyDayCrew(admin, mine[1].toLowerCase())
  if (!CREW_DAY_TOKEN_RE.test(token)) return null
  // org-scope-ok: lookup by a secret token column; the row names its own company, which every later query uses
  const { data, error } = await admin.from('crew_day_links').select('org_id, sub_id, expires_at').eq('token', token).maybeSingle()
  if (error || !data) return null
  const link = data as {
    org_id: string
    sub_id: string
    expires_at: string | null
  }
  // An expired link is dead even before anyone replaces it (it shows gate codes).
  if (!link.expires_at || Date.parse(link.expires_at) <= now.getTime()) return null
  const { data: sub } = await orgDb(admin, link.org_id).from('sub_contractors').select('id, company_name, active').eq('id', link.sub_id).maybeSingle()
  const s = sub as {
    id: string
    company_name: string | null
    active: boolean | null
  } | null
  if (!s || s.active === false) return null
  return {
    orgId: link.org_id,
    subId: s.id,
    crewName: s.company_name ?? 'Crew',
  }
}

/** Days a crew phone link works before it must be made again. */
export const CREW_DAY_LINK_DAYS = 30

/** Crews with a link that still works (never returns the token — it is shown once, when made). */
export async function crewDayLinkSubIds(admin: SupabaseClient, orgId: string, now = new Date()): Promise<Set<string>> {
  const { data, error } = await orgDb(admin, orgId).from('crew_day_links').select('sub_id, expires_at').gt('expires_at', now.toISOString())
  if (error) return new Set()
  return new Set(((data ?? []) as Array<{ sub_id: string }>).map((r) => r.sub_id))
}

/** Make (or replace) a crew's phone link. The old link stops working at once. */
export async function rotateCrewDayToken(
  admin: SupabaseClient,
  orgId: string,
  subId: string,
  userId: string
): Promise<{ ok: true; token: string; expiresInDays: number } | { ok: false; status: number; error: string }> {
  const db = orgDb(admin, orgId)
  const { data: sub } = await db.from('sub_contractors').select('id').eq('id', subId).maybeSingle()
  if (!sub) return { ok: false, status: 404, error: 'Crew not found' }
  const token = newCrewDayToken()
  const now = new Date()
  const { error } = await db.from('crew_day_links').upsert(
    {
      sub_id: subId,
      token,
      created_by: userId,
      created_at: now.toISOString(),
      expires_at: new Date(now.getTime() + CREW_DAY_LINK_DAYS * 86_400_000).toISOString(),
    },
    { onConflict: 'org_id,sub_id' }
  )
  if (error) {
    if (isServicePlansNotReadyError(error)) return { ok: false, status: 503, error: SERVICE_PLANS_NOT_READY }
    console.error('[service-plans] crew link failed', error)
    return { ok: false, status: 500, error: 'Could not make the link' }
  }
  return { ok: true, token, expiresInDays: CREW_DAY_LINK_DAYS }
}

/** A crew may act on its own service visits from yesterday and today only (a late "done" is fine; the future is not). */
/** Extra photos on one visit. The 4 required after photos (front, back, left, right) never count against it (lib/after-photos-db.ts countCrewVisitPhotos). */
export const CREW_VISIT_PHOTO_LIMIT = 20
const CREW_VISIT_UNFINISHED_LIMIT = 10

export async function loadCrewVisit(admin: SupabaseClient, crew: CrewDay, visitId: string, now = new Date()): Promise<{ id: string; status: string; customerId: string | null; completedAt: string | null } | null> {
  if (typeof visitId !== 'string' || !visitId) return null
  const today = ymdInZone(now, await loadOrgTimeZone(admin, crew.orgId))
  const { data } = await orgDb(admin, crew.orgId)
    .from('work_orders')
    .select('id, status, customer_id, completed_at')
    .eq('id', visitId)
    .eq('work_order_type', SERVICE_VISIT_TYPE)
    .eq('assigned_sub_id', crew.subId)
    .gte('scheduled_date', addDaysYmd(today, -1))
    .lte('scheduled_date', today)
    .maybeSingle()
  const r = data as { id: string; status: string; customer_id: string | null; completed_at?: string | null } | null
  return r ? { id: r.id, status: r.status, customerId: r.customer_id, completedAt: r.completed_at ?? null } : null
}

/** Why a crew may not start another photo upload on a visit, or null. Fails closed (public endpoint). */
export async function crewVisitUploadRefusal(admin: SupabaseClient, orgId: string, visitId: string, requiredAngle = false): Promise<string | null> {
  const { FILES_BUCKET, visitPhotoFolder } = await import('@/lib/files/storage')
  const { countCrewVisitPhotos, CREW_VISIT_REQUIRED_PHOTO_CAP } = await import('@/lib/after-photos-db')
  const [counted, { count, error }, { data: objects, error: listError }] = await Promise.all([
    countCrewVisitPhotos(admin, orgId, visitId).catch(() => null),
    orgDb(admin, orgId).from('photos').select('id', { count: 'exact', head: true }).eq('work_order_id', visitId),
    admin.storage.from(FILES_BUCKET).list(visitPhotoFolder(orgId, visitId), { limit: 1000 }),
  ])
  if (error || listError || !counted) return 'Couldn’t start the upload — try again.'
  // A required after-photo angle always has room (only a runaway retake count stops it); extras stop at the limit.
  if (requiredAngle ? counted.required >= CREW_VISIT_REQUIRED_PHOTO_CAP : counted.extras >= CREW_VISIT_PHOTO_LIMIT) return `That’s the most photos for one visit (${CREW_VISIT_PHOTO_LIMIT}).`
  if ((objects ?? []).length - (count ?? 0) >= CREW_VISIT_UNFINISHED_LIMIT) return 'Too many unfinished uploads on this visit — try again later.'
  const { countOrphanPreviews } = await import('@/lib/files/photo-preview-db')
  const orphans = await countOrphanPreviews(admin, visitPhotoFolder(orgId, visitId), (objects ?? []).map((o) => o.name))
  if (orphans === null) return 'Couldn’t start the upload — try again.'
  if (orphans >= CREW_VISIT_UNFINISHED_LIMIT) return 'Too many unfinished uploads on this visit — try again later.'
  return null
}

// ---------------------------------------------------------------------------------------------------------------------
// The invoicing hook
// ---------------------------------------------------------------------------------------------------------------------

export type BillableVisit = {
  visitId: string
  planId: string
  customerId: string | null
  propertyId: string | null
  completedAt: string
  servedOn: string
  /** 'service' = the plan's own visit; else a follow-on step's key (e.g. the inspection after a cleaning). */
  visitStep: string
  /** Per-visit plans: the price snapshot taken when the visit was planned. Per-month / per-year plans: null (bill the plan
   * at `planPriceOn(plan, <first day of the period>)`, which honours "new price starts on"). */
  price: number | null
  taxable: boolean
}

/**
 * THE read invoicing starts from (lib/service-billing-db.ts): visits marked done whose completion falls in
 * [fromIso, toIso). Per-visit plans bill each row at its `price`; per-month plans bill the plan's price for each month
 * with at least one done visit. Skipped / cancelled visits never bill. What was billed lives on the invoice lines
 * (job_invoice_items.work_order_id / service_plan_id + billing_month); nothing here is ever rewritten.
 */
export async function loadCompletedServiceVisits(admin: SupabaseClient, orgId: string, fromIso: string, toIso: string, opts: { visitIds?: string[] } = {}): Promise<BillableVisit[]> {
  const out: BillableVisit[] = []
  for (let page = 0; ; page += PAGE) {
    let q = orgDb(admin, orgId)
      .from('work_orders')
      .select('id, service_plan_id, customer_id, property_id, completed_at, scheduled_date, visit_step')
      .eq('work_order_type', SERVICE_VISIT_TYPE)
      .eq('status', 'completed')
      .gte('completed_at', fromIso)
      .lt('completed_at', toIso)
    if (opts.visitIds) q = q.in('id', opts.visitIds)
    const { data, error } = await q
      .order('id')
      .range(page, page + PAGE - 1)
    if (error) throw error
    const rows = (data ?? []) as Array<Record<string, unknown>>
    const charges = await loadCharges(
      admin,
      orgId,
      rows.map((r) => String(r.id))
    )
    for (const r of rows) {
      const c = charges.get(String(r.id))
      out.push({
        visitId: String(r.id),
        planId: String(r.service_plan_id),
        customerId: (r.customer_id as string | null) ?? null,
        propertyId: (r.property_id as string | null) ?? null,
        completedAt: String(r.completed_at),
        servedOn: String(r.scheduled_date),
        visitStep: (r.visit_step as string | null) ?? SERVICE_STEP,
        price: c?.price ?? null,
        taxable: c?.taxable ?? false,
      })
    }
    if ((data ?? []).length < PAGE) break
  }
  return out
}

/** Pause periods of the given plans from their history (paused / resumed / auto_resumed). null = could not read (callers fail closed). */
export async function loadPausePeriods(admin: SupabaseClient, orgId: string, planIds: string[], timeZone: string): Promise<Map<string, PausePeriod[]> | null> {
  const out = new Map<string, PausePeriod[]>()
  for (let i = 0; i < planIds.length; i += 100) {
    const chunk = planIds.slice(i, i + 100)
    const byPlan = new Map<string, Array<{ action: string; changed_at: string }>>()
    for (let page = 0; ; page += 1000) {
      const { data, error } = await orgDb(admin, orgId)
        .from('service_plan_changes')
        .select('plan_id, action, changed_at')
        .in('plan_id', chunk)
        .in('action', ['paused', 'resumed', 'auto_resumed'])
        .order('changed_at', { ascending: true })
        .order('id')
        .range(page, page + 999)
      if (error) {
        console.error('[service-plans] pause history read failed', error)
        return null
      }
      for (const r of (data ?? []) as Array<{ plan_id: string; action: string; changed_at: string }>) {
        const l = byPlan.get(r.plan_id) ?? []
        l.push(r)
        byPlan.set(r.plan_id, l)
      }
      if ((data ?? []).length < 1000) break
    }
    byPlan.forEach((rows, id) => out.set(id, pausePeriodsFromChanges(rows, (iso) => ymdInZone(new Date(iso), timeZone))))
  }
  return out
}
