/** Trade bills (switch `tradeBills`): is it on, has migration 202612290310 run, and what a newly recorded bill gets. Server-only. */
import type { SupabaseClient } from '@supabase/supabase-js'

import { codeForLine, slugifyCostCode, type CostCode } from '@/lib/cost-codes'
import { loadOrgFeatures } from '@/lib/org-features'
import { loadCostCodes } from '@/lib/project-tools/budget-db'
import { isYmd } from '@/lib/service-plans'
import { isMissingColumn, isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

/** On for this company (the switch needs job costs, lib/org-features.ts) and the database update has run. A read that fails for any other reason throws. */
export async function tradeBillsReady(admin: SupabaseClient, orgId: string): Promise<boolean> {
  if (!(await loadOrgFeatures(admin, orgId)).tradeBills) return false
  const { error } = await orgDb(admin, orgId).from('vendor_bill_payments').select('id').limit(1)
  if (isMissingTable(error)) return false
  if (error) throw new Error(`trade bills: ${error.message}`)
  return true
}

/** Trade bills, and the Supplier bills page too (migration 202612290520). Until it has run, bills are added on their purchase order only. */
export async function billsPageReady(admin: SupabaseClient, orgId: string): Promise<boolean> {
  if (!(await tradeBillsReady(admin, orgId))) return false
  const { error } = await orgDb(admin, orgId).from('purchase_order_bills').select('tied_cost').limit(1)
  if (isMissingColumn(error, 'tied_cost')) return false
  if (error) throw new Error(`supplier bills: ${error.message}`)
  return true
}

/** Costs on this job that a supplier bill took part of: what is on them now is only the rest. */
export async function partBilledCosts(admin: SupabaseClient, orgId: string, jobId: string): Promise<Set<string>> {
  if (!(await billsPageReady(admin, orgId))) return new Set()
  const { data, error } = await orgDb(admin, orgId).from('purchase_order_bills').select('tied_cost').eq('job_id', jobId).eq('status', 'active').not('tied_cost->part', 'is', null)
  if (error) throw new Error(`part billed costs: ${error.message}`)
  return new Set(((data ?? []) as Array<{ tied_cost: { line_id?: string } | null }>).flatMap((b) => b.tied_cost?.line_id ?? []))
}

/** The company's cost codes for its bills and orders; none at all while Project tools (budgets) is off. */
export async function billCodes(admin: SupabaseClient, orgId: string): Promise<CostCode[]> {
  return (await loadOrgFeatures(admin, orgId)).projectTools ? loadCostCodes(admin, orgId) : []
}

/** The company's code an order line was given: by code, or by its name (typed before there was a list). Null = none: it falls under its cost type. */
export function knownCode(typed: string | null | undefined, codes: readonly CostCode[]): string | null {
  const t = (typed ?? '').trim()
  if (!t) return null
  return codes.find((c) => c.code === t)?.code ?? codes.find((c) => slugifyCostCode(c.label) === slugifyCostCode(t))?.code ?? null
}

type OrderLines = ReadonlyArray<{ costCode: string | null; costType: string; quantity: number; unitCostCents: number }>

/** The code most of an order's money is under. */
export function mainCode(lines: OrderLines, codes: readonly CostCode[]): string | null {
  const sums = new Map<string, number>()
  for (const l of lines) {
    const code = codeForLine({ cost_code: knownCode(l.costCode, codes), cost_type: l.costType })
    sums.set(code, (sums.get(code) ?? 0) + Math.round(l.quantity * l.unitCostCents))
  }
  return Array.from(sums).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
}

/** What a new bill is saved with besides today's fields: `{}` for a company without trade bills, so its bill is exactly as before. */
export async function newBillExtras(admin: SupabaseClient, orgId: string, input: { dueDate?: unknown; costCode?: unknown }, lines: OrderLines): Promise<{ ok: true; extra: { due_date: string | null; cost_code: string | null } | null } | { ok: false; message: string }> {
  if (!(await tradeBillsReady(admin, orgId))) return { ok: true, extra: null }
  if (input.dueDate && !isYmd(input.dueDate)) return { ok: false, message: 'Pick a real due date.' }
  const codes = await billCodes(admin, orgId)
  if (input.costCode && !codes.some((c) => c.code === input.costCode)) return { ok: false, message: 'That cost code is not on your list.' }
  const code = (input.costCode as string | undefined) || mainCode(lines, codes)
  return { ok: true, extra: { due_date: (input.dueDate as string | undefined) || null, cost_code: codes.some((c) => c.code === code) ? code : null } }
}
