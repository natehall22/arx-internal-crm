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

/** Once the customer signed: the amount goes on the plan and the days on the schedule, each once. Never throws, safe to run again. */
export async function afterChangeOrderSigned(admin: SupabaseClient, orgId: string, changeOrderId: string): Promise<void> {
  await placeSignedChangeOrder(admin, orgId, changeOrderId)
  await applyAddedDays(admin, orgId, changeOrderId)
}

async function applyAddedDays(admin: SupabaseClient, orgId: string, changeOrderId: string): Promise<void> {
  try {
    if (!(await isOrgFeatureOn(orgId, 'fundingPlan'))) return
    const db = orgDb(admin, orgId)
    const { data, error } = await db.from('job_change_orders').select('job_id, project_id, status, added_days, days_applied_at').eq('id', changeOrderId).maybeSingle()
    if (isMissingColumn(error, 'added_days')) return
    if (error) throw new Error(error.message)
    const co = data as { job_id: string | null; project_id: string | null; status: string; added_days: number | null; days_applied_at: string | null } | null
    if (!co?.added_days || co.status !== 'completed' || co.days_applied_at) return
    let jobId = co.job_id
    if (!jobId && co.project_id) {
      const { data: job } = await db.from('production_jobs').select('id').eq('project_id', co.project_id).maybeSingle()
      jobId = (job as { id: string } | null)?.id ?? null
    }
    if (!jobId) return
    const today = await orgTodayYmd(admin, orgId)
    // Somebody moved a step in between: read again and work it out from there.
    for (let attempt = 0; attempt < 3; attempt++) {
      const stages = await db.from('job_stages').select('id, stage_key, name, trade, start_date, workdays, depends_on, done_at').eq('job_id', jobId).order('sort_order')
      if (stages.error && !isMissingTable(stages.error)) throw new Error(stages.error.message)
      const rows = ((stages.data ?? []) as Array<Record<string, unknown>>).map((r) => ({ id: String(r.id), key: String(r.stage_key), name: String(r.name), trade: (r.trade as string | null) ?? null, start: String(r.start_date), workdays: Number(r.workdays) || 1, dependsOn: (r.depends_on as string[]) ?? [], doneAt: (r.done_at as string | null) ?? null }))
      if (rows.length === 0) return // no schedule on this job yet
      const moved: ScheduleStage[] = addDaysToSchedule(rows, co.added_days, today)
      const moves = rows.flatMap((r, i) => (moved[i].start === r.start ? [] : [{ id: r.id, from: r.start, to: moved[i].start }]))
      const { data: answer, error: applyError } = await admin.rpc('apply_change_order_days', { p_org: orgId, p_job: jobId, p_co: changeOrderId, p_user: null, p_moves: moves })
      if (applyError) throw new Error(applyError.message)
      if (answer !== 'stale') return
    }
    console.error('[change order days] the schedule kept moving, not added', changeOrderId)
  } catch (e) {
    console.error('[change order days] not added', changeOrderId, (e as Error).message)
  }
}
