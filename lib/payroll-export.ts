import { calculateCommissionFromPlanForSale, type CompPlanForCalc } from '@/lib/calculate-commission-from-plan'
import {
  getSitOutcomeNormalizedIdSet,
  type InspectionOutcomeConfigRow,
} from '@/lib/inspection-outcomes'
import { SALE_AGREEMENT_TYPES } from '@/lib/sales-metrics'
import { fetchEffectiveSitOpportunitiesInPeriod } from '@/lib/dashboard-sit-metrics'
import { getCustomDateRange } from '@/lib/date-ranges'
import { EASTERN_TZ, getEasternMonthKey } from '@/lib/eastern-datetime'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'

export type PayrollParticipant = { userId: string; role: 'sales_rep' | 'setter' | 'owner' }

export type DealCommissionRoleParticipant = {
  userId: string
  role:
    | 'inspector'
    | 'field_manager'
    | 'senior_manager'
    | 'setter_manager_override'
    | 'closer_manager_override'
    | 'self_gen'
    | 'partner_owner'
    | 'custom'
  overrideAmount: number | null
  overridePercent: number | null
  premierPricingAmount: number | null
  sourceSnapshot?: Record<string, unknown>
}

/** Roles paid additively per job, outside the pool-scaled sales_rep/setter/owner set. */
export const ADDITIVE_DEAL_COMMISSION_ROLES: readonly DealCommissionRoleParticipant['role'][] = [
  'inspector',
  'field_manager',
  'senior_manager',
  'setter_manager_override',
  'closer_manager_override',
  'self_gen',
  // Written at sale by write_partner_owner_role(); pays only once a rate is set on the row.
  'partner_owner',
  'custom',
] as const

/**
 * Inspector/manager/custom roles from deal_commission_roles — additive per-job
 * participants that are NOT resolved from a comp plan. Their amounts join
 * rawByUser before scaleCommissionsToPool(), so they count inside the pool cap
 * and scale alongside every other line on the job.
 *
 * `setter` and `closer` rows are excluded on purpose: those users are
 * already paid through collectParticipants() and their comp plan, so paying them
 * from this table ADDITIVELY would double-count them. They are not ignored —
 * they are read separately by loadProducerCommissionOverrides() and REPLACE the
 * comp-plan amount for that job+user, which is a different operation entirely.
 *
 * Throws rather than returning [] on query failure — a read error here is
 * indistinguishable from "this job has no additive participants", and failing open
 * would silently underpay. Payroll fails closed (same rule as loadOrgSitOutcomeIdSet).
 */
export async function loadAdditiveDealCommissionParticipants(
  supabase: SupabaseClient,
  orgId: string,
  jobId: string
): Promise<DealCommissionRoleParticipant[]> {
  const { data, error } = await supabase
    .from('deal_commission_roles')
    .select('user_id, role, override_amount, override_percent, premier_pricing_amount')
    .eq('org_id', orgId)
    .eq('job_id', jobId)
    .in('role', ADDITIVE_DEAL_COMMISSION_ROLES as readonly string[])

  if (error) throw error

  return (data || []).map((row) => ({
    userId: row.user_id as string,
    role: row.role as DealCommissionRoleParticipant['role'],
    overrideAmount: row.override_amount != null ? Number(row.override_amount) : null,
    overridePercent: row.override_percent != null ? Number(row.override_percent) : null,
    premierPricingAmount:
      row.premier_pricing_amount != null ? Number(row.premier_pricing_amount) : null,
  }))
}

export type AdditiveParticipantAmount = {
  amount: number
  basis: 'flat' | 'percent' | 'none'
}

/**
 * Resolve what an additive participant earns on one job.
 *
 * **Precedence:** an explicit `override_amount` (flat dollars) wins over
 * `override_percent`. A row carrying neither pays nothing and is dropped by the
 * caller rather than written as a $0 line.
 *
 * `premier_pricing_amount` is deliberately NOT included — it is surfaced on the
 * statement as its own figure and has never had defined payout semantics. Folding
 * it in here would invent a payment rule nobody agreed to.
 */
export function resolveAdditiveParticipantAmount(
  participant: DealCommissionRoleParticipant,
  commissionBase: number
): AdditiveParticipantAmount {
  const flat = participant.overrideAmount
  if (flat != null && Number.isFinite(flat)) {
    return { amount: roundMoney(flat), basis: 'flat' }
  }
  const pct = participant.overridePercent
  if (pct != null && Number.isFinite(pct)) {
    return { amount: roundMoney(roundMoney(commissionBase) * (pct / 100)), basis: 'percent' }
  }
  return { amount: 0, basis: 'none' }
}

/**
 * `deal_commission_roles` roles that REPLACE a comp-plan-computed producer line
 * rather than paying on top of one.
 *
 * These are the storage-side names. `collectParticipants()` emits participant
 * roles (`sales_rep` / `setter` / `owner`); map one to the other with
 * `producerStorageRoleForParticipant()` before looking an override up.
 */
export const PRODUCER_OVERRIDE_STORAGE_ROLES = ['setter', 'closer'] as const
export type ProducerOverrideStorageRole = (typeof PRODUCER_OVERRIDE_STORAGE_ROLES)[number]

/**
 * Participant role → the `deal_commission_roles.role` that overrides it.
 *
 * `sales_rep` and `owner` both store as `closer`: the table has never had separate
 * names for them, and `collectParticipants()` dedupes by user id, so one person can
 * hold at most one of the two on a job — a `closer` row therefore still resolves to
 * exactly one line.
 */
export function producerStorageRoleForParticipant(
  role: PayrollParticipant['role']
): ProducerOverrideStorageRole {
  return role === 'setter' ? 'setter' : 'closer'
}

export type ProducerCommissionOverride = {
  jobId: string
  userId: string
  role: ProducerOverrideStorageRole
  overrideAmount: number | null
  overridePercent: number | null
}

export function producerOverrideKey(
  jobId: string,
  userId: string,
  role: ProducerOverrideStorageRole
): string {
  return `${jobId}|${userId}|${role}`
}

/**
 * Per-job overrides for the pool-scaled producer roles, keyed by
 * `producerOverrideKey()`.
 *
 * Throws rather than returning an empty map, for the same reason
 * `loadAdditiveDealCommissionParticipants()` does: a read error is
 * indistinguishable from "no overrides", and failing open would quietly pay the
 * standard comp plan on a deal an admin deliberately re-split.
 */
export async function loadProducerCommissionOverrides(
  supabase: SupabaseClient,
  orgId: string,
  jobIds: string[]
): Promise<Map<string, ProducerCommissionOverride>> {
  const out = new Map<string, ProducerCommissionOverride>()
  if (jobIds.length === 0) return out

  const { data, error } = await supabase
    .from('deal_commission_roles')
    .select('job_id, user_id, role, override_amount, override_percent')
    .eq('org_id', orgId)
    .in('job_id', jobIds)
    .in('role', PRODUCER_OVERRIDE_STORAGE_ROLES as readonly string[])

  if (error) throw error

  for (const row of data || []) {
    const override: ProducerCommissionOverride = {
      jobId: row.job_id as string,
      userId: row.user_id as string,
      role: row.role as ProducerOverrideStorageRole,
      overrideAmount: row.override_amount != null ? Number(row.override_amount) : null,
      overridePercent: row.override_percent != null ? Number(row.override_percent) : null,
    }
    out.set(producerOverrideKey(override.jobId, override.userId, override.role), override)
  }
  return out
}

/**
 * What an override says a producer earns on one job, or `null` when the row does
 * not override anything and the comp plan should still decide.
 *
 * **Precedence** matches `resolveAdditiveParticipantAmount()`: an explicit
 * `override_amount` (flat dollars) wins over `override_percent`.
 *
 * **A row with neither value set is NOT an override.** It is the shape the admin UI
 * writes when an override is cleared, so treating it as "$0" would silently unpay a
 * rep who was only ever meant to fall back to their plan. An explicit `0`, by
 * contrast, IS an override — that is how a producer is taken off a deal whose
 * commission is being re-split to other people.
 */
export function resolveProducerOverrideAmount(
  override: ProducerCommissionOverride | undefined,
  commissionBase: number
): { amount: number; basis: 'flat' | 'percent' } | null {
  if (!override) return null
  const flat = override.overrideAmount
  if (flat != null && Number.isFinite(flat)) {
    return { amount: roundMoney(flat), basis: 'flat' }
  }
  const pct = override.overridePercent
  if (pct != null && Number.isFinite(pct)) {
    return { amount: roundMoney(roundMoney(commissionBase) * (pct / 100)), basis: 'percent' }
  }
  return null
}

export function collectParticipants(
  job: {
    salesperson_id?: string | null
  },
  opportunity: {
    owner_user_id?: string | null
    setter_user_id?: string | null
  } | null
): PayrollParticipant[] {
  const out: PayrollParticipant[] = []
  const seen = new Set<string>()
  const sp = job.salesperson_id
  if (sp) {
    seen.add(sp)
    out.push({ userId: sp, role: 'sales_rep' })
  }
  if (opportunity?.setter_user_id && !seen.has(opportunity.setter_user_id)) {
    seen.add(opportunity.setter_user_id)
    out.push({ userId: opportunity.setter_user_id, role: 'setter' })
  }
  if (opportunity?.owner_user_id && !seen.has(opportunity.owner_user_id)) {
    seen.add(opportunity.owner_user_id)
    out.push({ userId: opportunity.owner_user_id, role: 'owner' })
  }
  return out
}

export function monthKeyFromSaleDate(saleDate: string | null): string | null {
  if (!saleDate || saleDate.length < 7) return null
  return saleDate.slice(0, 7)
}

export type PayrollExportRow = {
  job_id: string
  job_number: string
  /** From linked customers row when job.customer_id is set */
  customer_name: string | null
  sale_date: string | null
  address_text: string
  sale_amount: number | null
  commission_comp_base: number | null
  pool_cap: number | null
  user_id: string
  user_name: string
  participant_role: string
  comp_plan_id: string | null
  comp_plan_name: string | null
  plan_type: string | null
  base_rate_pct: number | null
  volume_bonus_rate_pct: number
  volume_bonus_flat: number
  effective_rate_pct: number
  raw_commission: number
  scaled_commission: number
  pool_cap_enforced: boolean
  unsupported_plan: boolean
  note: string | null
  hourly_earnings?: number | null
  total_earnings?: number | null
}

import type { SupabaseClient } from '@supabase/supabase-js'
import { compPlanAsOf, COMP_PLAN_VERSION_FLOOR_DATE, normalizeCompPlanBody, type CompPlanVersionRow } from '@/lib/comp-plan-version'
import { defaultWindowsForUser, selectDefaultForRole, type ActiveHistoryRow, type OrgDefaultCompPlanRow } from '@/lib/comp-plan-defaults'
import { orgTodayYmd } from '@/lib/project-tools/org-today'

type UserCompRow = {
  user_id: string
  effective_from: string
  effective_to: string | null
  override_percentage: number | null
  hourly_rate_override: number | null
  comp_plans: Record<string, unknown> | null
  /** 'org_default' when no assignment existed and the role's default plan applied. */
  source?: 'assignment' | 'org_default'
}

/**
 * Plan versions, cached for the life of one Supabase client.
 *
 * `createServiceClient()` returns a fresh client per call site, so this is effectively
 * per-request: long enough to keep materialization from re-reading versions once per
 * participant per job, short enough that an amend is visible on the next request.
 */
const versionCacheByClient = new WeakMap<SupabaseClient, Map<string, Promise<CompPlanVersionRow[]>>>()

function loadCompPlanVersions(
  supabase: SupabaseClient,
  orgId: string
): Promise<CompPlanVersionRow[]> {
  let byOrg = versionCacheByClient.get(supabase)
  if (!byOrg) {
    byOrg = new Map()
    versionCacheByClient.set(supabase, byOrg)
  }
  // The promise is cached (not the rows), so reads running side by side share one request; a failed read is forgotten.
  const cached = byOrg.get(orgId)
  if (cached) return cached
  const p = readCompPlanVersions(supabase, orgId)
  const m = byOrg
  p.catch(() => {
    if (m.get(orgId) === p) m.delete(orgId)
  })
  byOrg.set(orgId, p)
  return p
}

async function readCompPlanVersions(supabase: SupabaseClient, orgId: string): Promise<CompPlanVersionRow[]> {
  const { data, error } = await supabase
    .from('comp_plan_versions')
    .select(
      'comp_plan_id, effective_from, plan_type, base_percentage, flat_amount, hourly_rate, unit_rate, unit_type, hybrid_components, tiers, volume_bonuses, team_overrides, is_manager_plan, personal_sales_enabled, team_override_enabled'
    )
    .eq('org_id', orgId)
  // Fail closed, same as the assignment read below: a version read that errors must
  // never quietly fall through to today's plan body and restate historical pay.
  if (error) throw error
  return (data || []) as unknown as CompPlanVersionRow[]
}

/**
 * Preview only (lib/payroll-plan-preview.ts): makes THIS client resolve one plan's pay terms as the proposed body on every date,
 * leaving every other plan as stored. Nothing is written; the cache is per client, so no other request sees it.
 */
export async function seedCompPlanVersionsForPreview(supabase: SupabaseClient, orgId: string, planId: string, body: Record<string, unknown>): Promise<void> {
  const real = await loadCompPlanVersions(supabase, orgId)
  const hypothetical = { comp_plan_id: planId, effective_from: COMP_PLAN_VERSION_FLOOR_DATE, ...normalizeCompPlanBody(body) } as unknown as CompPlanVersionRow
  versionCacheByClient.get(supabase)?.set(orgId, Promise.resolve([...real.filter((v) => v.comp_plan_id !== planId), hypothetical]))
}

type UserPayFlags = { role: string | null; active: boolean | null; isTestAccount: boolean }

/** Role / active / test-account flag. `users.is_test_account` may not exist yet (additive migration): treat as false. */
const payFlagsCache = new WeakMap<SupabaseClient, Map<string, Promise<UserPayFlags>>>()

function loadUserPayFlags(supabase: SupabaseClient, userId: string, orgId: string): Promise<UserPayFlags> {
  // Per client (≈ per request), like the plan-version cache: materializing N jobs reads each person once.
  let m = payFlagsCache.get(supabase)
  if (!m) payFlagsCache.set(supabase, (m = new Map()))
  const key = `${orgId}:${userId}`
  let p = m.get(key)
  if (!p) {
    p = readUserPayFlags(supabase, userId, orgId)
    p.catch(() => m!.delete(key))
    m.set(key, p)
  }
  return p
}

/** True for a flagged test account (users.is_test_account): never earns a pay line — plan, per-job override or additive credit. */
export async function isTestAccountUser(supabase: SupabaseClient, userId: string, orgId: string): Promise<boolean> {
  return (await loadUserPayFlags(supabase, userId, orgId)).isTestAccount
}

async function readUserPayFlags(supabase: SupabaseClient, userId: string, orgId: string): Promise<UserPayFlags> {
  let res = await supabase.from('users').select('role, active, is_test_account').eq('id', userId).eq('org_id', orgId).maybeSingle()
  if (res.error && (res.error as { code?: string }).code === '42703') {
    res = (await supabase.from('users').select('role, active').eq('id', userId).eq('org_id', orgId).maybeSingle()) as typeof res
  }
  if (res.error) throw res.error
  const u = res.data as { role?: string | null; active?: boolean | null; is_test_account?: boolean | null } | null
  return { role: u?.role ?? null, active: u?.active ?? null, isTestAccount: u?.is_test_account === true }
}

export async function loadActiveCompPlanForUser(
  supabase: SupabaseClient,
  userId: string,
  orgId: string,
  saleDate: string
): Promise<UserCompRow | null> {
  // Test accounts never earn pay lines, assigned plan or not.
  const flags = await loadUserPayFlags(supabase, userId, orgId)
  if (flags.isTestAccount) return null

  const { data, error } = await supabase
    .from('user_comp_plans')
    .select('user_id, effective_from, effective_to, override_percentage, hourly_rate_override, comp_plans(*)')
    .eq('user_id', userId)
    .eq('org_id', orgId)
    .lte('effective_from', saleDate)
    .or(`effective_to.is.null,effective_to.gte.${saleDate}`)
    .order('effective_from', { ascending: false })
    .limit(1)
    .maybeSingle()

  // A read failure is not the same as "no assignment". Payroll must fail closed
  // instead of silently choosing a different plan or paying nothing.
  if (error) throw error

  if (data && (data as { comp_plans?: unknown }).comp_plans) {
    const row = data as unknown as UserCompRow
    // The assignment says WHICH plan applied on the sale date; the version says what
    // that plan's terms WERE on it. Without this, amending a plan today would restate
    // every past job — the reason plan edits were 409'd outright before versioning.
    const plan = row.comp_plans as (Record<string, unknown> & { id: string }) | null
    if (plan?.id) {
      const versions = await loadCompPlanVersions(supabase, orgId)
      return { ...row, comp_plans: compPlanAsOf(plan, versions, saleDate) }
    }
    return row
  }

  // No assignment. Historical pay stays assignment-driven: a default is used only for sale dates on/after the
  // default's own effective_from (org_default_comp_plans), so adding one never restates earlier pay.
  return loadOrgDefaultPlanForUser(supabase, userId, orgId, saleDate, flags)
}

async function loadOrgDefaultPlanForUser(
  supabase: SupabaseClient,
  userId: string,
  orgId: string,
  saleDate: string,
  flags: UserPayFlags
): Promise<UserCompRow | null> {
  const { data: defaults, error } = await supabase
    .from('org_default_comp_plans')
    .select('role, comp_plan_id, effective_from')
    .eq('org_id', orgId)
    .lte('effective_from', saleDate)
  // Same fail-closed rule as the assignment read. (Before the migration the table is missing: treat as no defaults.)
  if (error) {
    if ((error as { code?: string }).code === '42P01' || /does not exist|schema cache/i.test(String(error.message))) return null
    throw error
  }
  const rows = (defaults ?? []) as OrgDefaultCompPlanRow[]
  if (rows.length === 0) return null

  const chosen = selectDefaultForRole(rows, flags.role, saleDate)
  if (!chosen) return null
  // When does the default apply to THIS person (active on the sale date, before their first assignment, not a test account)?
  const [{ data: assigns, error: aErr }, { data: hist, error: hErr }] = await Promise.all([
    supabase.from('user_comp_plans').select('effective_from').eq('user_id', userId).eq('org_id', orgId),
    supabase.from('user_payroll_active_history').select('effective_from, is_active').eq('user_id', userId).eq('org_id', orgId),
  ])
  if (aErr) throw aErr
  if (hErr) throw hErr
  const day = saleDate.slice(0, 10)
  const wins = defaultWindowsForUser({
    defaultFrom: rows.filter((r) => r.role === chosen.role).map((r) => r.effective_from).sort()[0],
    isTestAccount: flags.isTestAccount,
    activeNow: flags.active,
    activeHistory: ((hist ?? []) as Array<{ effective_from: string; is_active: boolean }>).map((h): ActiveHistoryRow => ({ effectiveFrom: h.effective_from, isActive: h.is_active })),
    assignmentFromDates: ((assigns ?? []) as Array<{ effective_from: string }>).map((r) => r.effective_from),
  })
  if (!wins.some((w) => day >= w.from && (w.to === null || day <= w.to))) return null

  const { data: plan, error: planErr } = await supabase.from('comp_plans').select('*').eq('id', chosen.comp_plan_id).eq('org_id', orgId).maybeSingle()
  if (planErr) throw planErr
  if (!plan) return null
  const versions = await loadCompPlanVersions(supabase, orgId)
  return {
    user_id: userId,
    effective_from: chosen.effective_from,
    effective_to: null,
    override_percentage: null,
    hourly_rate_override: null,
    comp_plans: compPlanAsOf(plan as Record<string, unknown> & { id: string }, versions, saleDate),
    source: 'org_default',
  }
}

/**
 * True when commission export would resolve a plan for this user on the job sale date
 * (an active `user_comp_plans` row with a joined plan).
 */
export async function hasResolvableCompPlanForUserOnDate(
  supabase: SupabaseClient,
  orgId: string,
  userId: string,
  saleDate: string | null | undefined
): Promise<boolean> {
  const ymd =
    saleDate && String(saleDate).length >= 10
      ? String(saleDate).slice(0, 10)
      : await orgTodayYmd(supabase, orgId)
  const row = await loadActiveCompPlanForUser(supabase, userId, orgId, ymd)
  return row != null
}

function roundMoney(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100
}

export async function loadOrgSitOutcomeIdSet(
  supabase: SupabaseClient,
  orgId: string
): Promise<Set<string>> {
  const { data: orgRow, error } = await supabase
    .from('orgs')
    .select('settings')
    .eq('id', orgId)
    .maybeSingle()
  // A query failure here must not be treated as "org has no custom sit-outcome
  // config" (which falls back to defaults and would silently compute tier bonuses
  // from the wrong outcome set) — propagate it so payroll fails closed instead.
  if (error) throw error
  const raw = orgRow?.settings as { inspection_outcomes?: InspectionOutcomeConfigRow[] } | undefined
  return getSitOutcomeNormalizedIdSet(raw?.inspection_outcomes)
}

/**
 * Per-user monthly sits (setter vs owner attribution) and install sales counts by owner,
 * aligned with dashboard sit/sale attribution.
 */
export async function buildMonthlyTierMetricMaps(
  supabase: SupabaseClient,
  orgId: string,
  monthFrom: string,
  monthTo: string
): Promise<{
  sitsBySetterMonth: Map<string, number>
  sitsByOwnerMonth: Map<string, number>
  salesByOwnerMonth: Map<string, number>
  /** Opportunity ids with a qualifying inspection_outcome that couldn't be dated
   * (no inspection_outcome_at, no qualifying status row) — excluded from
   * sitsBySetterMonth/sitsByOwnerMonth rather than guessed from an unrelated
   * timestamp. Payroll admins should resolve these opportunities' inspection dates. */
  skippedOpportunityIds: string[]
}> {
  const sitsBySetterMonth = new Map<string, number>()
  const sitsByOwnerMonth = new Map<string, number>()
  const salesByOwnerMonth = new Map<string, number>()
  const skippedOpportunityIds: string[] = []

  // Half-open [start, end) boundary in the org's payroll timezone (Eastern) — monthFrom/
  // monthTo are calendar-month first/last days, so end is Eastern midnight of the day
  // after monthTo. Prevents a late-evening Eastern sit near month-end from rolling into
  // the next UTC calendar month's tier bucket.
  const { start, end } = getCustomDateRange(monthFrom, monthTo, EASTERN_TZ)
  const startIso = start.toISOString()
  const endIso = end.toISOString()

  const sitSet = await loadOrgSitOutcomeIdSet(supabase, orgId)
  if (sitSet.size > 0) {
    // Resolves each opportunity's FIRST qualifying sit (not whatever the
    // opportunity's inspection_outcome column currently holds) so a later
    // re-attempt can't shift which month a sit's bonus tier counts
    // toward — same resolution the per-unit sit-pay calculation uses.
    // Let failures propagate: a payroll export computed from an empty sit map
    // would look valid while silently omitting every tier bonus.
    const sitOpps = await fetchEffectiveSitOpportunitiesInPeriod(supabase, {
      orgId,
      startIso,
      endIso,
      sitOutcomeIdSet: sitSet,
      eligibilityMode: 'first_qualifying',
      onSkippedForMissingTimestamp: (oppId) => skippedOpportunityIds.push(oppId),
    })
    for (const o of sitOpps) {
      const mk = getEasternMonthKey(o.inspection_outcome_at)
      if (!mk) continue
      if (o.setter_user_id) {
        const key = `${o.setter_user_id}|${mk}`
        sitsBySetterMonth.set(key, (sitsBySetterMonth.get(key) || 0) + 1)
      }
      if (o.owner_user_id) {
        const key = `${o.owner_user_id}|${mk}`
        sitsByOwnerMonth.set(key, (sitsByOwnerMonth.get(key) || 0) + 1)
      }
    }
  }

  const contracts = await fetchSupabaseAllPages<{
    customer_signed_at: string | null
    opportunity_id: string | null
    opportunities: { owner_user_id: string | null } | { owner_user_id: string | null }[] | null
  }>(async (from, to) =>
    supabase
      .from('order_form_contracts')
      .select('customer_signed_at, opportunity_id, opportunities!inner(owner_user_id, org_id)')
      .eq('org_id', orgId)
      .in('agreement_type', SALE_AGREEMENT_TYPES)
      .eq('status', 'completed')
      .not('customer_signed_at', 'is', null)
      .gte('customer_signed_at', startIso)
      .lt('customer_signed_at', endIso)
      .order('customer_signed_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to)
  )

  const seen = new Set<string>()
  for (const c of contracts) {
    const rawOpp = c.opportunities as unknown
    const opp = (Array.isArray(rawOpp) ? rawOpp[0] : rawOpp) as
      | { owner_user_id: string | null }
      | null
      | undefined
    const owner = opp?.owner_user_id
    if (!owner) continue
    const mk = getEasternMonthKey(c.customer_signed_at)
    if (!mk) continue
    const dedupe = `${owner}|${mk}|${c.opportunity_id as string}`
    if (seen.has(dedupe)) continue
    seen.add(dedupe)
    const key = `${owner}|${mk}`
    salesByOwnerMonth.set(key, (salesByOwnerMonth.get(key) || 0) + 1)
  }

  return { sitsBySetterMonth, sitsByOwnerMonth, salesByOwnerMonth, skippedOpportunityIds }
}

export function periodSitsAndCloseRateForParticipant(input: {
  userId: string
  monthKey: string | null
  participantRole: PayrollParticipant['role']
  sitsBySetterMonth: Map<string, number>
  sitsByOwnerMonth: Map<string, number>
  salesByOwnerMonth: Map<string, number>
}): { periodSits: number; periodClosingRatePct: number | null } {
  if (!input.monthKey) {
    return { periodSits: 0, periodClosingRatePct: null }
  }
  const key = `${input.userId}|${input.monthKey}`
  if (input.participantRole === 'setter') {
    return {
      periodSits: input.sitsBySetterMonth.get(key) || 0,
      periodClosingRatePct: null,
    }
  }
  const sits = input.sitsByOwnerMonth.get(key) || 0
  const sales = input.salesByOwnerMonth.get(key) || 0
  return {
    periodSits: sits,
    periodClosingRatePct: sits > 0 ? Math.round((sales / sits) * 1000) / 10 : null,
  }
}

/**
 * Key for one payable line inside the pool-cap calculation.
 *
 * User id alone is not enough: one person can hold two paying roles on the same
 * job (closing it and inspecting it), and those must scale as two separate lines
 * rather than collapsing into a single map entry.
 */
export function poolKey(userId: string, role: string): string {
  return `${userId}|${role}`
}

export function scaleCommissionsToPool(
  rawByUser: Map<string, number>,
  poolCap: number
): { scaled: Map<string, number>; enforced: boolean } {
  let sum = 0
  rawByUser.forEach((v) => {
    sum += v
  })
  sum = roundMoney(sum)
  if (sum <= poolCap || sum <= 0) {
    return { scaled: new Map(rawByUser), enforced: false }
  }
  // Full precision on purpose. Rounding the factor itself to cents lets the scaled
  // total drift ABOVE the cap — e.g. a $2,520 cap on $3,010 of raw commission gives
  // 0.83721..., which rounds to 0.84 and pays out $2,528.40.
  const factor = poolCap / sum
  const scaled = new Map<string, number>()
  rawByUser.forEach((v, k) => {
    scaled.set(k, roundMoney(v * factor))
  })

  // Rounding each line to cents can still leave the total a few cents over. Take
  // that drift off the largest line so the cap is a real ceiling. Ties break on the
  // lower key so the same inputs always produce the same payout split.
  let scaledTotal = 0
  scaled.forEach((v) => {
    scaledTotal += v
  })
  const drift = roundMoney(roundMoney(scaledTotal) - poolCap)
  if (drift > 0) {
    let adjustKey: string | null = null
    let adjustValue = -Infinity
    scaled.forEach((v, k) => {
      if (v > adjustValue || (v === adjustValue && adjustKey != null && k < adjustKey)) {
        adjustValue = v
        adjustKey = k
      }
    })
    if (adjustKey != null) {
      scaled.set(adjustKey, Math.max(0, roundMoney(adjustValue - drift)))
    }
  }

  return { scaled, enforced: true }
}

export function computeRawCommissionForParticipant(input: {
  plan: CompPlanForCalc
  commissionableAmount: number
  periodSits: number
  periodClosingRatePct: number | null
  overridePercentage: number | null
}) {
  return calculateCommissionFromPlanForSale({
    plan: input.plan,
    commissionableAmount: input.commissionableAmount,
    periodSits: input.periodSits,
    periodClosingRatePct: input.periodClosingRatePct,
    overridePercentage: input.overridePercentage,
  })
}
