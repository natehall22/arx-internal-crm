/**
 * What a change order adds for a company on the funding plan (migration 202612290110): how many work days it adds, and who pays.
 * One place for the form's choices, the check on save, and what happens once it is signed. Off, or before the migration = nothing
 * is offered and nothing is written, so every change order is made and printed as before.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { addDaysToSchedule, type ScheduleStage } from '@/lib/job-schedule'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { isMissingColumn, isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { placeSignedChangeOrder } from './plan-db'

export type ChangeOrderChoices = { addedDays: boolean; payers: Array<{ id: string; name: string; kind: string }> }
const NONE: ChangeOrderChoices = { addedDays: false, payers: [] }

/** What the change order form may ask. The caller has checked the person may make change orders on this job. */
export async function changeOrderChoices(admin: SupabaseClient, orgId: string, jobId: string | null): Promise<ChangeOrderChoices> {
  if (!(await isOrgFeatureOn(orgId, 'fundingPlan'))) return NONE
  const db = orgDb(admin, orgId)
  const probe = await db.from('job_change_orders').select('added_days').limit(1)
  if (isMissingColumn(probe.error, 'added_days')) return NONE
  if (probe.error) throw new Error(`change order choices: ${probe.error.message}`)
  if (!jobId) return { addedDays: true, payers: [] }
  const { data, error } = await db.from('job_funding_payers').select('id, name, kind').eq('job_id', jobId).is('removed_at', null).order('created_at')
  if (error && !isMissingTable(error)) throw new Error(`change order payers: ${error.message}`)
  return { addedDays: true, payers: (data ?? []) as ChangeOrderChoices['payers'] }
}

/** The columns a new change order stores for what was picked; {} when nothing was (or the company does not use it). */
export async function changeOrderExtraColumns(admin: SupabaseClient, orgId: string, jobId: string | null, input: { addedDays?: unknown; fundingPayerId?: unknown }): Promise<{ ok: true; columns: { added_days?: number; funding_payer_id?: string } } | { ok: false; error: string }> {
  const blank = (v: unknown) => v === undefined || v === null || v === ''
  if (blank(input.addedDays) && blank(input.fundingPayerId)) return { ok: true, columns: {} }
  const choices = await changeOrderChoices(admin, orgId, jobId)
  if (!choices.addedDays) return { ok: true, columns: {} }
  const columns: { added_days?: number; funding_payer_id?: string } = {}
  if (!blank(input.addedDays)) {
    const days = Number(input.addedDays)
    if (!Number.isInteger(days) || days < 0 || days > 365) return { ok: false, error: 'Added days is a whole number, up to 365' }
    if (days > 0) columns.added_days = days
  }
  if (!blank(input.fundingPayerId)) {
    const payer = choices.payers.find((p) => p.id === input.fundingPayerId)
    if (!payer) return { ok: false, error: 'Pick who pays from this job’s funding plan' }
    columns.funding_payer_id = payer.id
  }
  return { ok: true, columns }
}

/** The added days a change order prints. Null = none, or the column is not there yet. Any other failed read throws: the customer signs what it says. */
export async function addedDaysOf(admin: SupabaseClient, orgId: string, changeOrderId: string): Promise<number | null> {
  const { data, error } = await orgDb(admin, orgId).from('job_change_orders').select('added_days').eq('id', changeOrderId).maybeSingle()
  if (isMissingColumn(error, 'added_days')) return null
  if (error) throw new Error(`change order days: ${error.message}`)
  return (data as { added_days: number | null } | null)?.added_days ?? null
}

/** Once the customer signed: the amount goes on the plan, once. The days wait for a person (`confirmAddedDays`). Never throws, safe to run again. */
export async function afterChangeOrderSigned(admin: SupabaseClient, orgId: string, changeOrderId: string): Promise<void> {
  await placeSignedChangeOrder(admin, orgId, changeOrderId)
}

export type WaitingDays = { id: string; number: string; days: number }

/** Signed change orders whose added days nobody has confirmed yet. The caller has checked the person may see the job's schedule. */
export async function waitingAddedDays(admin: SupabaseClient, orgId: string, job: { id: string; project_id: string | null }): Promise<WaitingDays[]> {
  if (!(await isOrgFeatureOn(orgId, 'fundingPlan'))) return []
  const q = orgDb(admin, orgId).from('job_change_orders').select('id, co_number, added_days').eq('status', 'completed').not('added_days', 'is', null).is('days_applied_at', null)
  const { data, error } = await (job.project_id ? q.or(`job_id.eq.${job.id},and(job_id.is.null,project_id.eq.${job.project_id})`) : q.eq('job_id', job.id)).order('created_at')
  if (isMissingColumn(error, 'added_days')) return []
  if (error) throw new Error(`added days: ${error.message}`)
  return ((data ?? []) as Array<{ id: string; co_number: string; added_days: number }>).map((c) => ({ id: c.id, number: c.co_number, days: c.added_days }))
}

/**
 * A person confirmed how many work days the schedule moves (delays overlap, so it can be fewer than the change order says, or 0).
 * Moves every step not started yet and marks the change order done, both or neither, once. The caller has checked they may edit the job.
 */
export async function confirmAddedDays(admin: SupabaseClient, ctx: { orgId: string; userId: string; job: { id: string; project_id: string | null } }, input: { changeOrderId?: unknown; days?: unknown }): Promise<{ ok: true; already?: boolean } | { error: string; status: number }> {
  const days = input.days
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 0 || days > 365) return { error: 'Work days is a whole number, up to 365', status: 400 }
  if (!(await isOrgFeatureOn(ctx.orgId, 'fundingPlan'))) return { error: 'The funding plan is turned off for this company', status: 403 }
  const db = orgDb(admin, ctx.orgId)
  const { data: found, error: readError } = await db.from('job_change_orders').select('id, job_id, project_id').eq('id', String(input.changeOrderId ?? '')).maybeSingle()
  const co = found as { id: string; job_id: string | null; project_id: string | null } | null
  if (readError && readError.code !== '22P02') return { error: 'Could not read the change order. Try again.', status: 500 }
  if (!co || !(co.job_id === ctx.job.id || (!co.job_id && !!co.project_id && co.project_id === ctx.job.project_id))) return { error: 'Change order not found', status: 404 }
  const today = await orgTodayYmd(admin, ctx.orgId)
  // Somebody moved a step in between: read again and work it out from there.
  for (let attempt = 0; attempt < 3; attempt++) {
    const stages = await db.from('job_stages').select('id, stage_key, name, trade, start_date, workdays, depends_on, done_at').eq('job_id', ctx.job.id).order('sort_order')
    if (stages.error) return { error: 'Could not read the schedule. Try again.', status: 500 }
    const rows = ((stages.data ?? []) as Array<Record<string, unknown>>).map((r) => ({ id: String(r.id), key: String(r.stage_key), name: String(r.name), trade: (r.trade as string | null) ?? null, start: String(r.start_date), workdays: Number(r.workdays) || 1, dependsOn: (r.depends_on as string[]) ?? [], doneAt: (r.done_at as string | null) ?? null }))
    const moved: ScheduleStage[] = addDaysToSchedule(rows, days, today)
    const moves = rows.flatMap((r, i) => (moved[i].start === r.start ? [] : [{ id: r.id, from: r.start, to: moved[i].start }]))
    const { data: answer, error } = await admin.rpc('apply_change_order_days', { p_org: ctx.orgId, p_job: ctx.job.id, p_co: co.id, p_user: ctx.userId, p_days: days, p_moves: moves })
    if (error) {
      console.error('[change order days]', co.id, error.message)
      return { error: 'Could not move the schedule. Try again.', status: 500 }
    }
    if (answer === 'nothing') return { error: 'This change order is not signed, or adds no days', status: 409 }
    if (answer !== 'stale') return { ok: true, already: answer === 'already' }
  }
  return { error: 'Someone else is changing the schedule. Try again.', status: 409 }
}
