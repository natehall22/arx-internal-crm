import type { SupabaseClient } from '@supabase/supabase-js'

import { roundMoney } from '@/lib/money'
import { streetOf } from '@/lib/payroll-pay-sheet'
import { orgDb } from '@/lib/supabase/org-db'
import { ensureNextOpenPeriod, isPeriodClaimedError, periodIsEditable, periodRefusalMessage } from '@/lib/payroll-periods'

export type PayrollAdjustment = {
  id: string
  userId: string
  jobId: string | null
  amount: number
  reason: string
  kind: string
  periodId: string
  /** kind recurring_commission only: the service plan's customer and street (no job to name). */
  customer?: string
  address?: string
  /** kind recurring_commission only: which share this line is (from its source_key). */
  role?: 'seller' | 'setter'
}

/** Every live (not void) adjustment on a period. The one read, used by the screen, statements and CSV. */
export async function loadPeriodAdjustments(admin: SupabaseClient, orgId: string, periodId: string): Promise<PayrollAdjustment[]> {
  const { data, error } = await admin
    .from('payroll_adjustments')
    .select('*')
    .eq('org_id', orgId)
    .eq('payroll_period_id', periodId)
    .neq('status', 'void')
    .order('created_at', { ascending: true })
  if (error) {
    // Before the migration the table does not exist: no adjustments, never a failed screen.
    if ((error as { code?: string }).code === '42P01' || /does not exist|schema cache/i.test(String(error.message))) return []
    throw error
  }
  const rows = (data ?? []) as Array<Record<string, unknown>>
  const who = await recurringLineWho(admin, orgId, rows)
  return rows.map((r) => ({
    id: r.id as string,
    userId: r.user_id as string,
    jobId: (r.job_id as string | null) ?? null,
    amount: roundMoney(Number(r.amount) || 0),
    reason: r.reason as string,
    kind: r.kind as string,
    periodId: r.payroll_period_id as string,
    ...(who.get(r.service_plan_id as string) ?? {}),
    ...(r.kind === 'recurring_commission' ? { role: String(r.source_key ?? '').endsWith(':setter') ? ('setter' as const) : ('seller' as const) } : {}),
  }))
}

/** Recurring-commission lines have no job: name the plan's customer and street instead (read only when such a line exists). */
async function recurringLineWho(admin: SupabaseClient, orgId: string, rows: Array<Record<string, unknown>>): Promise<Map<string, { customer?: string; address?: string }>> {
  const out = new Map<string, { customer?: string; address?: string }>()
  const planIds = Array.from(new Set(rows.filter((r) => r.kind === 'recurring_commission' && r.service_plan_id).map((r) => r.service_plan_id as string)))
  if (!planIds.length) return out
  const db = orgDb(admin, orgId)
  const { data: plans } = await db.from('service_plans').select('id, customer_id, property_id').in('id', planIds)
  const ps = (plans ?? []) as Array<{ id: string; customer_id: string | null; property_id: string | null }>
  const cIds = Array.from(new Set(ps.map((p) => p.customer_id).filter(Boolean))) as string[]
  const pIds = Array.from(new Set(ps.map((p) => p.property_id).filter(Boolean))) as string[]
  const [cs, pr] = await Promise.all([
    cIds.length ? db.from('customers').select('id, name').in('id', cIds) : Promise.resolve({ data: [] }),
    pIds.length ? db.from('properties').select('id, address_line1').in('id', pIds) : Promise.resolve({ data: [] }),
  ])
  const cName = new Map(((cs.data ?? []) as Array<{ id: string; name: string | null }>).map((c) => [c.id, c.name ?? '']))
  const pAddr = new Map(((pr.data ?? []) as Array<{ id: string; address_line1: string | null }>).map((p) => [p.id, p.address_line1 ?? '']))
  for (const p of ps) out.set(p.id, { customer: cName.get(p.customer_id ?? '') || undefined, address: streetOf(pAddr.get(p.property_id ?? '')) })
  return out
}

export type AddAdjustmentResult = { ok: true; id: string; periodId: string; nextWeek: boolean } | { ok: false; status: number; error: string }

/**
 * "Fix a mistake". An OPEN week takes the line itself; a locked/paid week never changes, so the line goes on the next
 * open week (created if needed) and records which week it fixes.
 */
export async function addAdjustment(
  admin: SupabaseClient,
  input: { orgId: string; actorUserId: string; viewedPeriodId: string; userId: string; amount: number; reason: string; jobId?: string | null; kind?: string }
): Promise<AddAdjustmentResult> {
  const { orgId } = input
  const amount = roundMoney(input.amount)
  const reason = input.reason.trim().slice(0, 300)
  if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 100_000) return { ok: false, status: 400, error: 'Enter an amount (not zero)' }
  if (!reason) return { ok: false, status: 400, error: 'Say why, in a few words' }

  const { data: period } = await admin.from('payroll_periods').select('id, status, cutoff_at, lock_claimed_at').eq('id', input.viewedPeriodId).eq('org_id', orgId).maybeSingle()
  if (!period) return { ok: false, status: 404, error: 'Week not found' }
  if (period.status === 'cancelled') return { ok: false, status: 409, error: 'That week was cancelled' }
  const { data: user } = await admin.from('users').select('id').eq('id', input.userId).eq('org_id', orgId).maybeSingle()
  if (!user) return { ok: false, status: 404, error: 'Person not found' }

  // Mid-approval (a live lock claim) the week is frozen: wait a moment rather than slip a line in under the lock.
  if (period.status === 'open' && !periodIsEditable(period)) return { ok: false, status: 409, error: 'This week is being approved right now. Try again in a minute.' }
  const open = period.status === 'open'
  const target = open ? { id: period.id as string } : await ensureNextOpenPeriod(admin, orgId, period.cutoff_at as string)
  const { data, error } = await admin
    .from('payroll_adjustments')
    .insert({
      org_id: orgId,
      payroll_period_id: target.id,
      user_id: input.userId,
      job_id: input.jobId ?? null,
      amount,
      reason,
      kind: input.kind ?? 'fix',
      status: 'pending',
      source_period_id: open ? null : (period.id as string),
      created_by: input.actorUserId,
    })
    .select('id')
    .single()
  if (isPeriodClaimedError(error)) return { ok: false, status: 409, error: periodRefusalMessage(error) }
  if (error || !data) {
    console.error('payroll adjustment insert', error)
    return { ok: false, status: 500, error: 'Could not save the fix' }
  }
  return { ok: true, id: data.id as string, periodId: target.id, nextWeek: !open }
}

/** Remove a fix that is still on an OPEN week. (Voided, not deleted: the history stays.) */
export async function voidAdjustment(admin: SupabaseClient, orgId: string, id: string): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const { data: adj } = await admin.from('payroll_adjustments').select('id, payroll_period_id, status, kind').eq('id', id).eq('org_id', orgId).maybeSingle()
  if (!adj || adj.status === 'void') return { ok: false, status: 404, error: 'Fix not found' }
  if (adj.kind === 'recurring_commission') return { ok: false, status: 409, error: 'That line follows the customer’s payments on its own. Change the pay plan’s recurring commission instead.' }
  if (adj.kind === 'advance' || adj.kind === 'advance_recovery') return { ok: false, status: 409, error: 'That line belongs to an advance. Stop the advance from the Advances list instead.' }
  const { data: period } = await admin.from('payroll_periods').select('status, lock_claimed_at').eq('id', adj.payroll_period_id as string).eq('org_id', orgId).maybeSingle()
  if (!period || !periodIsEditable(period)) return { ok: false, status: 409, error: 'That week is already approved (or being approved)' }
  const { error } = await admin.from('payroll_adjustments').update({ status: 'void' }).eq('id', id).eq('org_id', orgId).eq('status', 'pending')
  if (isPeriodClaimedError(error)) return { ok: false, status: 409, error: periodRefusalMessage(error) }
  if (error) return { ok: false, status: 500, error: 'Could not remove the fix' }
  // Re-check: if an approval claimed the week between the read and the write, put the line back (the check was frozen).
  const { data: after } = await admin.from('payroll_periods').select('status, lock_claimed_at').eq('id', adj.payroll_period_id as string).eq('org_id', orgId).maybeSingle()
  if (!after || !periodIsEditable(after)) {
    await admin.from('payroll_adjustments').update({ status: 'pending' }).eq('id', id).eq('org_id', orgId).eq('status', 'void')
    return { ok: false, status: 409, error: 'That week is already approved (or being approved)' }
  }
  return { ok: true }
}
