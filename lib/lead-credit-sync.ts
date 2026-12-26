/**
 * THE one way a lead's setter / closer reaches its deals, projects and visits (server only).
 *
 * The lead page, a visit reassignment and a logged inspection result used to write the lead's people over every deal on the lead, on any
 * save, signed deals included. The rules now, in one place:
 *   - only a person that REALLY changed in this save is copied, and only that field (`creditChange`; nothing changed = no query, no write);
 *   - a sold deal (signed sale agreement, or a live job) is never touched from here, nor its project or job: that credit is what people are
 *     paid on and is written only by lib/deal-sale-credit.ts (an owner, with a reason, logged). It comes back in `kept` so the caller says so;
 *   - an open deal follows the change, whatever it held before.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { isSaleCreditNote } from '@/lib/deal-sale-credit'
import { SALE_AGREEMENT_TYPES } from '@/lib/sales-metrics'
import { CANCELLED_JOB_STATUS } from '@/lib/job-status'
import { syncCloserAttributionDownstream } from '@/lib/payroll-attribution-sync'
import { orgDb } from '@/lib/supabase/org-db'

export type CreditPeople = { setter: string | null | undefined; closer: string | null | undefined }
/** Only the people that changed; an absent key means "leave alone", null means "cleared". */
export type CreditChange = { setter?: string | null; closer?: string | null }

/** Pure: what this save changed. */
export function creditChange(before: CreditPeople, after: CreditPeople): CreditChange {
  const out: CreditChange = {}
  if ((before.setter ?? null) !== (after.setter ?? null)) out.setter = after.setter ?? null
  if ((before.closer ?? null) !== (after.closer ?? null)) out.closer = after.closer ?? null
  return out
}

function rowsOf<T>(r: { data: unknown; error: { message: string } | null }, what: string): T[] {
  if (r.error) throw new Error(`lead credit: ${what}: ${r.error.message}`)
  return (r.data ?? []) as T[]
}

/** Which of these deals are sold: a completed sale agreement, or a job that was not cancelled. Throws on a failed read (never "none"). */
export async function soldDealIds(admin: SupabaseClient, orgId: string, dealIds: readonly string[]): Promise<Set<string>> {
  const sold = new Set<string>()
  if (dealIds.length === 0) return sold
  const db = orgDb(admin, orgId)
  const ids = [...dealIds]
  const [contracts, projects] = await Promise.all([
    db.from('order_form_contracts').select('opportunity_id').in('opportunity_id', ids).eq('status', 'completed').in('agreement_type', [...SALE_AGREEMENT_TYPES]),
    db.from('projects').select('id, opportunity_id').in('opportunity_id', ids),
  ])
  for (const c of rowsOf<{ opportunity_id: string }>(contracts, 'agreements')) sold.add(c.opportunity_id)
  const dealOf = new Map(rowsOf<{ id: string; opportunity_id: string }>(projects, 'projects').map((p) => [p.id, p.opportunity_id]))
  if (dealOf.size) {
    const jobs = await db.from('production_jobs').select('project_id').in('project_id', Array.from(dealOf.keys())).neq('status', CANCELLED_JOB_STATUS)
    for (const j of rowsOf<{ project_id: string }>(jobs, 'jobs')) sold.add(dealOf.get(j.project_id)!)
  }
  return sold
}

type Deal = { id: string; setter_user_id: string | null; owner_user_id: string | null }

/**
 * Copy a changed setter / closer to the lead's open deals (or to one deal), their projects, and a project made from the lead before any
 * deal. Returns the sold deals it left alone. A failed read throws before anything is written.
 */
export async function syncLeadCredit(
  admin: SupabaseClient,
  args: { orgId: string; leadId: string | null; /** Only this deal (a visit that belongs to one). */ opportunityId?: string | null; change: CreditChange }
): Promise<{ changed: string[]; kept: string[] }> {
  const { orgId, leadId, opportunityId, change } = args
  if (!('setter' in change) && !('closer' in change)) return { changed: [], kept: [] }
  if (!opportunityId && !leadId) return { changed: [], kept: [] }
  const db = orgDb(admin, orgId)
  const read = db.from('opportunities').select('id, setter_user_id, owner_user_id')
  const deals = rowsOf<Deal>(await (opportunityId ? read.eq('id', opportunityId) : read.eq('lead_id', leadId)), 'deals')
  const sold = await soldDealIds(admin, orgId, deals.map((d) => d.id))
  const open = deals.filter((d) => !sold.has(d.id))
  const patch: Partial<Deal> = {
    ...('setter' in change ? { setter_user_id: change.setter ?? null } : {}),
    ...('closer' in change ? { owner_user_id: change.closer ?? null } : {}),
  }
  if (open.length) {
    rowsOf(await db.from('opportunities').update(patch).in('id', open.map((d) => d.id)).select('id'), 'deals not updated')
    // Signed in the same moment: that sale keeps the people it was signed with.
    const justSold = await soldDealIds(admin, orgId, open.map((d) => d.id))
    for (const d of open.filter((x) => justSold.has(x.id))) {
      const back = Object.fromEntries(Object.keys(patch).map((k) => [k, d[k as keyof Deal]]))
      let q = db.from('opportunities').update(back).eq('id', d.id)
      for (const [k, v] of Object.entries(patch)) q = v === null ? q.is(k, null) : q.eq(k, v)
      rowsOf(await q.select('id'), 'signed deal not put back')
      sold.add(d.id)
    }
  }
  const changed = open.filter((d) => !sold.has(d.id)).map((d) => d.id)
  if ('closer' in change) {
    for (const id of changed) await syncCloserAttributionDownstream(admin, { orgId, closerUserId: change.closer ?? null, opportunityId: id })
    if (leadId && !opportunityId) await syncLooseProjects(admin, orgId, leadId, change.closer ?? null)
  }
  return { changed, kept: Array.from(sold) }
}

/** A project made from the lead with no deal on it yet: signing credits its owner, so it follows the lead until it has a job. */
async function syncLooseProjects(admin: SupabaseClient, orgId: string, leadId: string, closer: string | null): Promise<void> {
  const db = orgDb(admin, orgId)
  const loose = rowsOf<{ id: string }>(await db.from('projects').select('id').eq('lead_id', leadId).is('opportunity_id', null), 'projects').map((p) => p.id)
  if (!loose.length) return
  const busy = new Set(rowsOf<{ project_id: string }>(await db.from('production_jobs').select('project_id').in('project_id', loose), 'jobs').map((j) => j.project_id))
  const free = loose.filter((id) => !busy.has(id))
  if (free.length) rowsOf(await db.from('projects').update({ owner_user_id: closer }).in('id', free).is('opportunity_id', null).select('id'), 'projects not updated')
}

/** The lead's booked inspections follow the change too: only the changed person, never a visit on a deal that was left alone. */
export async function syncLeadVisits(admin: SupabaseClient, args: { orgId: string; leadId: string; change: CreditChange; kept: readonly string[] }): Promise<void> {
  const { orgId, leadId, change, kept } = args
  const patch: Record<string, string | null> = {
    ...('setter' in change ? { canvasser_user_id: change.setter ?? null } : {}),
    ...('closer' in change ? { closer_user_id: change.closer ?? null } : {}),
  }
  if (!Object.keys(patch).length) return
  const db = orgDb(admin, orgId)
  const visits = rowsOf<{ id: string; appointment_type: string | null; opportunity_id: string | null }>(
    await db.from('scheduled_appointments').select('id, appointment_type, opportunity_id').eq('lead_id', leadId).eq('status', 'scheduled'),
    'visits'
  ).filter((v) => (!v.appointment_type || v.appointment_type === 'inspection') && !(v.opportunity_id && kept.includes(v.opportunity_id)))
  for (const v of visits) {
    const { error } = await db.from('scheduled_appointments').update(patch).eq('id', v.id)
    if (error) console.error('[lead-credit] visit not updated', v.id, error.message)
    if (change.closer) {
      await db.from('pending_status_prompts').update({ closer_user_id: change.closer, dismissed: false, snooze_count: 0 }).eq('appointment_id', v.id).eq('completed', false)
    }
  }
}

/**
 * Pure: what logging a visit's result puts on its open deal: who ran it and who set it. Someone who set the deal's credit on purpose
 * (`byHand`) is never overruled by a visit; then only an empty person is filled in. The lead's own setter only ever fills an empty one.
 */
export function creditFromVisit(
  deal: { setter_user_id: string | null; owner_user_id: string | null },
  visit: { closer_user_id?: string | null; canvasser_user_id?: string | null } | null | undefined,
  leadSetterId: string | null | undefined,
  byHand: boolean
): { setter_user_id?: string; owner_user_id?: string } {
  const pick = (current: string | null, fromVisit: string | null | undefined, fallback?: string | null) => {
    const next = fromVisit && (!byHand || !current) ? fromVisit : !current ? fallback || null : null
    return next && next !== current ? next : null
  }
  const closer = pick(deal.owner_user_id, visit?.closer_user_id)
  const setter = pick(deal.setter_user_id, visit?.canvasser_user_id, leadSetterId)
  return { ...(closer ? { owner_user_id: closer } : {}), ...(setter ? { setter_user_id: setter } : {}) }
}

/** The credit a logged visit result puts on its deal now: nothing on a sold deal. Throws when it cannot be read. */
export async function visitCreditForDeal(
  admin: SupabaseClient,
  args: { orgId: string; opportunityId: string; visit: Parameters<typeof creditFromVisit>[1]; leadSetterId: string | null | undefined }
): Promise<ReturnType<typeof creditFromVisit>> {
  const { orgId, opportunityId } = args
  const db = orgDb(admin, orgId)
  const deal = rowsOf<Deal>(await db.from('opportunities').select('id, setter_user_id, owner_user_id').eq('id', opportunityId), 'deal')[0]
  if (!deal || (await soldDealIds(admin, orgId, [opportunityId])).has(opportunityId)) return {}
  const notes = rowsOf<{ body: string | null }>(await db.from('activities').select('body').eq('opportunity_id', opportunityId).eq('type', 'note').limit(500), 'credit notes')
  return creditFromVisit(deal, args.visit, args.leadSetterId, notes.some((n) => isSaleCreditNote(n.body)))
}

export const CREDIT_KEPT_NOTE = 'A signed deal on this lead keeps its sale credit. An owner can change it on the deal, with a reason.'
