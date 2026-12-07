/**
 * Comp plan writes the one-section screen needs beyond the existing assign / end RPCs (Nathan, 2026-12-07):
 *
 *  - `setTeamOverrideRate`: change a plan's team override % from a date, for everyone on it — one new, append-only row in
 *    management_comp_overlay_plan_versions (who + why on the row). Before this the rate could only change by re-assigning
 *    a manager (POST /api/admin/comp-plan-overlays), which made "change the plan's team %" a per-person chore.
 *  - `loadSalesOnDate`: jobs sold on a date where these people are credited (salesperson, deal setter or deal owner — the
 *    same people payroll's collectParticipants pays), for the "already has a sale today" warning.
 *  - `compPlanWriteError`: the old database's refusals in plain words, so the screen degrades until migration
 *    202612070040 is applied.
 *
 * Payroll never calls this file. Callers gate with payrollAdminAllowed first.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { orgDb } from '@/lib/supabase/org-db'
import { isMissingFunctionNamed } from '@/lib/supabase/errors'

export type { ManagementOverlayLane as OverlayLane } from '@/lib/management-comp-overlay'
import type { ManagementOverlayLane as OverlayLane } from '@/lib/management-comp-overlay'

export function isYmd(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

/** A team override above this is a typo, not a plan. Matches MAX_RATE in /api/admin/comp-rates. */
export const MAX_OVERRIDE_RATE = 25

/**
 * The percent an override pays. An explicit value wins; otherwise the caller supplies the rate already in force (the
 * latest plan version on the effective date, or the plan's base_percentage when this is the plan's first assignment).
 */
export function resolveOverrideRate(raw: unknown, rateInForce: unknown): { rate: number } | { error: string } {
  const provided = typeof raw === 'string' ? raw.trim() : raw
  const useCurrent = provided === undefined || provided === null || provided === ''
  const source = useCurrent ? rateInForce : provided
  if (source === undefined || source === null || source === '') {
    return { error: 'An override rate is required — the selected overlay plan has no rate yet.' }
  }
  const rate = Number(source)
  if (!Number.isFinite(rate)) return { error: 'Override rate must be a number' }
  if (rate < 0) return { error: 'Override rate cannot be negative' }
  if (rate > MAX_OVERRIDE_RATE) {
    return { error: `Override rate cannot exceed ${MAX_OVERRIDE_RATE}% — check for a typo` }
  }
  if (Math.round(rate * 100) !== rate * 100) {
    return { error: 'Override rate supports at most 2 decimal places (e.g. 1.00)' }
  }
  return { rate }
}

export type WriteResult = { ok: true; changed: boolean } | { ok: false; status: number; error: string; code?: string }

/** Set a plan's team override % for one lane from a date (today or later, company calendar). Idempotent. */
export async function setTeamOverrideRate(
  admin: SupabaseClient,
  input: { orgId: string; planId: string; lane: unknown; rate: unknown; effectiveFrom: unknown; byUserId: string; reason: unknown },
  now: Date = new Date()
): Promise<WriteResult> {
  const lane: OverlayLane | null = input.lane === 'setter' || input.lane === 'closer' ? input.lane : null
  const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
  if (!lane || !isYmd(input.effectiveFrom)) return { ok: false, status: 400, error: 'Plan, lane and start date are required.' }
  if (!reason) return { ok: false, status: 400, error: 'A change reason is required for payroll history.' }
  const rateResult = resolveOverrideRate(input.rate, null)
  if ('error' in rateResult) return { ok: false, status: 400, error: rateResult.error }
  const effectiveFrom = input.effectiveFrom
  const today = await orgTodayYmd(admin, input.orgId, now)
  if (effectiveFrom < today) return { ok: false, status: 400, error: 'A team override change cannot start before today.' }

  const db = orgDb(admin, input.orgId)
  const { data: plan, error: planError } = await db.from('comp_plans').select('id, is_active').eq('id', input.planId).maybeSingle()
  if (planError) return { ok: false, status: 500, error: 'Could not read the plan.' }
  if (!plan || plan.is_active !== true) return { ok: false, status: 404, error: 'Active plan not found.' }

  const { data: versions, error: vErr } = await db
    .from('management_comp_overlay_plan_versions')
    .select('override_percent, effective_from')
    .eq('comp_plan_id', input.planId)
    .eq('lane', lane)
    .lte('effective_from', effectiveFrom)
    .order('effective_from', { ascending: false })
    .limit(1)
  if (vErr) return { ok: false, status: 500, error: 'Could not read the current team override.' }
  const current = (versions ?? [])[0] as { override_percent: unknown; effective_from: string } | undefined
  if (current && Number(current.override_percent) === rateResult.rate) return { ok: true, changed: false }
  if (current && current.effective_from === effectiveFrom) {
    return { ok: false, status: 409, error: 'The team override already changed on that date. Pick a later date.', code: 'same_day' }
  }

  const { error: insErr } = await db.from('management_comp_overlay_plan_versions').insert({
    comp_plan_id: input.planId,
    lane,
    override_percent: rateResult.rate,
    effective_from: effectiveFrom,
    created_by_user_id: input.byUserId,
    change_reason: reason,
  })
  if (insErr) {
    if ((insErr as { code?: string }).code === '23505') {
      return { ok: false, status: 409, error: 'The team override already changed on that date. Pick a later date.', code: 'same_day' }
    }
    return { ok: false, status: 500, error: 'Could not save the team override.' }
  }
  return { ok: true, changed: true }
}

export type SaleOnDate = { jobId: string; jobNumber: string | null; userId: string }

/**
 * Jobs with this sale date on which any of these people are credited (salesperson, or the deal's setter / owner).
 * Cancelled jobs are not sales. Read-only.
 */
export async function loadSalesOnDate(admin: SupabaseClient, orgId: string, userIds: string[], date: string): Promise<SaleOnDate[]> {
  const ids = Array.from(new Set(userIds.filter(Boolean)))
  if (ids.length === 0 || !isYmd(date)) return []
  const db = orgDb(admin, orgId)
  const { data: jobs, error } = await db
    .from('production_jobs')
    .select('id, job_number, salesperson_id, project_id, status, sale_date')
    .eq('sale_date', date)
    .neq('status', 'cancelled')
  if (error) throw error
  const rows = (jobs ?? []) as Array<{ id: string; job_number: string | null; salesperson_id: string | null; project_id: string | null; sale_date: string }>
  const sameDay = rows.filter((j) => String(j.sale_date).slice(0, 10) === date)
  if (sameDay.length === 0) return []
  const projectIds = Array.from(new Set(sameDay.map((j) => j.project_id).filter((v): v is string => Boolean(v))))
  const oppByProject = new Map<string, { owner_user_id: string | null; setter_user_id: string | null }>()
  if (projectIds.length) {
    const { data: projects, error: pErr } = await db.from('projects').select('id, opportunity_id').in('id', projectIds)
    if (pErr) throw pErr
    const oppIds = Array.from(new Set(((projects ?? []) as Array<{ opportunity_id: string | null }>).map((p) => p.opportunity_id).filter((v): v is string => Boolean(v))))
    if (oppIds.length) {
      const { data: opps, error: oErr } = await db.from('opportunities').select('id, owner_user_id, setter_user_id').in('id', oppIds)
      if (oErr) throw oErr
      const oppById = new Map(((opps ?? []) as Array<{ id: string; owner_user_id: string | null; setter_user_id: string | null }>).map((o) => [o.id, o]))
      for (const p of (projects ?? []) as Array<{ id: string; opportunity_id: string | null }>) {
        const o = p.opportunity_id ? oppById.get(p.opportunity_id) : undefined
        if (o) oppByProject.set(p.id, o)
      }
    }
  }
  const wanted = new Set(ids)
  const out: SaleOnDate[] = []
  for (const j of sameDay) {
    const opp = j.project_id ? oppByProject.get(j.project_id) : undefined
    const credited = new Set([j.salesperson_id, opp?.setter_user_id ?? null, opp?.owner_user_id ?? null].filter((v): v is string => Boolean(v)))
    for (const u of Array.from(credited)) if (wanted.has(u)) out.push({ jobId: j.id, jobNumber: j.job_number, userId: u })
  }
  return out
}

/**
 * A database refusal in plain words. `needsUpdate` = the old functions are still in place (migration 202612070040).
 * `planPurpose`: which plan the write was for — "plan not found" means "needs the update" only for a primary plan's team
 * override (the old function refused those); for any other plan it means the plan is turned off or gone.
 */
export function compPlanWriteError(
  err: string | { message?: string | null; code?: string | null } | null | undefined,
  ctx: { planPurpose?: string | null; undo?: boolean } = {}
): { message: string; needsUpdate: boolean } {
  const m = String(typeof err === 'string' ? err : err?.message ?? '')
  const code = typeof err === 'string' ? '' : String(err?.code ?? '')
  if (code === '23P01' || /exclusion constraint|_no_overlap/i.test(m)) {
    return { message: 'Someone just changed this person\u2019s plan. Refresh and try again.', needsUpdate: false }
  }
  if (/must start after today/i.test(m)) {
    return { message: 'Starting today needs a database update that is not in yet. Pick tomorrow for now.', needsUpdate: true }
  }
  if (/active management overlay plan not found/i.test(m)) {
    return ctx.planPurpose === 'primary'
      ? { message: 'Adding a team override to this plan needs a database update that is not in yet.', needsUpdate: true }
      : { message: 'This plan is turned off or no longer exists. Refresh the page.', needsUpdate: false }
  }
  if (ctx.undo && /future (primary comp-plan|management overlay) assignment not found/i.test(m)) {
    return { message: 'Undoing a change made today needs a database update that is not in yet.', needsUpdate: true }
  }
  if (/future (primary comp-plan|management overlay) assignment not found|team override change not found/i.test(m)) {
    return { message: 'Only a change that has not started, or one made today that starts today, can be undone. End it instead.', needsUpdate: false }
  }
  if (/already settled/i.test(m)) return { message: 'Pay for that day is already approved, so this can\u2019t be undone. End it instead.', needsUpdate: false }
  if (/undo that first/i.test(m)) return { message: 'Someone was put on this team override at this rate today. Undo that first.', needsUpdate: false }
  if (/already starts on or after this date|already scheduled on or after this date/i.test(m)) {
    return { message: 'This person already has a change on or after that date. Undo or cancel it first, or pick a later date.', needsUpdate: false }
  }
  if (/may only be cancelled or end-dated through audited payroll operations/i.test(m)) {
    return { message: 'This person\u2019s team override already changed today. Undo that change first, or pick a later date.', needsUpdate: false }
  }
  if (/no direct reports/i.test(m)) {
    return { message: 'Nobody reports to this person on that date, so a team override cannot start. Set who reports to them on the Users page first.', needsUpdate: false }
  }
  if (/cannot start before today|cannot be in the past/i.test(m)) return { message: 'Pick today or a later date.', needsUpdate: false }
  return { message: m || 'Could not save.', needsUpdate: false }
}

/**
 * Undo a team override rate change that has not paid anything yet (scheduled later, or starting today and made today):
 * SQL cancel_management_overlay_version keeps the full row + who + why in management_overlay_version_cancellations.
 */
export async function undoTeamOverrideRate(
  admin: SupabaseClient,
  input: { orgId: string; versionId: unknown; byUserId: string; reason: unknown }
): Promise<WriteResult> {
  const versionId = typeof input.versionId === 'string' ? input.versionId : ''
  const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
  if (!versionId) return { ok: false, status: 400, error: 'Pick the change to undo.' }
  if (!reason) return { ok: false, status: 400, error: 'Say why (kept in payroll history).' }
  const { error } = await admin.rpc('cancel_management_overlay_version', {
    p_org_id: input.orgId,
    p_version_id: versionId,
    p_created_by_user_id: input.byUserId,
    p_change_reason: reason,
  })
  if (!error) return { ok: true, changed: true }
  if (isMissingFunctionNamed(error, 'cancel_management_overlay_version')) {
    return { ok: false, status: 409, error: 'Undoing a team override change needs a database update that is not in yet.', code: 'needs_migration' }
  }
  return { ok: false, status: 400, error: compPlanWriteError(error).message }
}
