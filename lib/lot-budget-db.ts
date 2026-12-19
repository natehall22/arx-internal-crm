/**
 * Builder budget on a lot's PO — database side (server only; the rules are lib/lot-budget.ts). Everything company-scoped
 * through orgDb. ONE reader (`loadLotBudgets`) and ONE writer (`setLotPoBudget`). Nothing here refuses work or billing.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { recordJobChanges } from '@/lib/job-changes'
import { billedByLot, lotBudgetOf, parseBudgetInput, type BudgetInvoiceRow, type LotBudget } from '@/lib/lot-budget'
import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

const CHUNK = 100
const MAX_LOTS = 300
const asRows = <T,>(v: unknown) => (Array.isArray(v) ? (v as T[]) : [])
type Err = { code?: string; message?: string }

async function inChunks<T>(ids: string[], read: (chunk: string[]) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const out: T[] = []
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await read(ids.slice(i, i + CHUNK))
    if (error) throw error
    out.push(...asRows<T>(data))
  }
  return out
}

export const BUDGET_NOT_READY = 'Budgets need a database update first'

/**
 * Budget, billed and left for each lot job in `jobIds` (callers pass ids they loaded company-scoped; they are re-read here
 * company-scoped anyway). `ready` false = migration 202612190040 is not applied: callers hide every budget line.
 * Only lots WITH a budget are returned (an unknown budget shows nothing and never warns). Billed = issued invoices before tax,
 * counted against `billed_to_job_id` when set, else the invoice's own job (lib/lot-budget.ts billedByLot).
 */
export async function loadLotBudgets(admin: SupabaseClient, orgId: string, jobIds: readonly string[]): Promise<{ ready: boolean; byJob: Map<string, LotBudget> }> {
  const byJob = new Map<string, LotBudget>()
  const ids = Array.from(new Set(jobIds.filter(Boolean)))
  if (ids.length === 0) return { ready: true, byJob }
  const db = orgDb(admin, orgId)
  let jobs: Array<{ id: string; po_budget_cents: number | string | null }>
  try {
    jobs = await inChunks(ids, (c) => db.from('production_jobs').select('id, po_budget_cents').in('id', c))
  } catch (e) {
    if (isMissingColumn(e as Err, 'po_budget_cents')) return { ready: false, byJob }
    throw e
  }
  const budgeted = jobs.filter((j) => j.po_budget_cents != null)
  if (budgeted.length === 0) return { ready: true, byJob }
  const lotIds = budgeted.map((j) => j.id)
  const cols = 'id, job_id, status, total_cents, tax_cents, billed_to_job_id'
  // The lot's own invoices (billed_to_job_id is read so one billed to ANOTHER lot is moved there) + invoices billed to it from other jobs.
  const own = await inChunks<BudgetInvoiceRow>(lotIds, (c) => db.from('job_invoices').select(cols).in('job_id', c))
  const moved = await inChunks<BudgetInvoiceRow>(lotIds, (c) => db.from('job_invoices').select(cols).in('billed_to_job_id', c))
  const billed = billedByLot([...own, ...moved], lotIds)
  for (const j of budgeted) byJob.set(j.id, lotBudgetOf(Number(j.po_budget_cents), billed.get(j.id) ?? 0))
  return { ready: true, byJob }
}

/** loadLotBudgets for screens: any read failure hides the budget lines (logged) instead of breaking the page. */
export async function loadLotBudgetsSafe(admin: SupabaseClient, orgId: string, jobIds: readonly string[]): Promise<{ ready: boolean; byJob: Map<string, LotBudget> }> {
  try {
    return await loadLotBudgets(admin, orgId, jobIds)
  } catch (e) {
    console.error('[lot-budget] read failed', e instanceof Error ? e.message : (e as Err)?.message ?? e)
    return { ready: false, byJob: new Map() }
  }
}

/**
 * THE writer: set (or clear, blank = "not known") the builder's budget on one lot or on several ticked lots. The caller has
 * checked the person may edit jobs AND see money. Ids come from the browser: only this company's live jobs on a lot
 * (property in a development) are touched. A lot already at that budget writes nothing (a double tap is harmless).
 * Every change gets a job history row (field `po_budget`, a money field: hidden from people without money access).
 */
export async function setLotPoBudget(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  a: { jobIds: string[]; budget: unknown }
): Promise<{ ok: true; updated: number; skipped: number } | { ok: false; status: number; error: string }> {
  const parsed = parseBudgetInput(a.budget)
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error }
  const ids = Array.from(new Set(a.jobIds.filter((x) => typeof x === 'string' && x)))
  if (ids.length === 0 || ids.length > MAX_LOTS) return { ok: false, status: 400, error: `Pick between 1 and ${MAX_LOTS} lots` }
  const db = orgDb(admin, orgId)
  let jobs: Array<{ id: string; property_id: string | null; status: string | null; cancelled_at: string | null; po_budget_cents: number | string | null }>
  try {
    jobs = await inChunks(ids, (c) => db.from('production_jobs').select('id, property_id, status, cancelled_at, po_budget_cents').in('id', c))
  } catch (e) {
    if (isMissingColumn(e as Err, 'po_budget_cents')) return { ok: false, status: 409, error: BUDGET_NOT_READY }
    return { ok: false, status: 500, error: 'Could not read the lots' }
  }
  const live = jobs.filter((j) => j.property_id && !j.cancelled_at && j.status !== 'cancelled')
  const props = await inChunks<{ id: string; community: string | null }>(Array.from(new Set(live.map((j) => j.property_id as string))), (c) => db.from('properties').select('id, community').in('id', c)).catch(() => [])
  const onLot = new Set(props.filter((p) => (p.community ?? '').trim()).map((p) => p.id))
  const same = (v: number | string | null) => (v == null ? null : Number(v)) === parsed.cents
  const change = live.filter((j) => onLot.has(j.property_id as string) && !same(j.po_budget_cents))
  if (change.length === 0) return { ok: true, updated: 0, skipped: ids.length }
  const at = new Date().toISOString()
  const done: string[] = []
  for (let i = 0; i < change.length; i += CHUNK) {
    const { data, error } = await db
      .from('production_jobs')
      .update({ po_budget_cents: parsed.cents, po_budget_set_by: userId, po_budget_set_at: at })
      .in('id', change.slice(i, i + CHUNK).map((j) => j.id))
      .select('id')
    if (error) return { ok: false, status: 500, error: done.length ? `Saved ${done.length} lots, then could not save the rest` : 'Could not save the budget' }
    done.push(...asRows<{ id: string }>(data).map((r) => r.id))
  }
  const before = new Map(change.map((j) => [j.id, j.po_budget_cents == null ? null : Number(j.po_budget_cents) / 100]))
  const after = parsed.cents == null ? null : parsed.cents / 100
  for (const id of done) await recordJobChanges(admin, orgId, id, userId, 'billing', [{ field: 'po_budget', label: 'Builder PO budget', old: before.get(id) ?? null, new: after }])
  return { ok: true, updated: done.length, skipped: ids.length - done.length }
}
