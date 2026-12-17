/** Client-safe half of lib/job-commission-actual.ts (the types, the labels and the profit arithmetic, integer cents). */

export type JobCommissionSource = 'paid' | 'planned' | 'estimate' | 'unrecorded'
/**
 * `unrecorded`: the job was paid outside the CRM (production_jobs.payroll_settled_externally_at) and nobody has recorded how much
 * (external_pay_records). The amount is unknown, so there is no profit figure — never a planner estimate shown as paid.
 */
export type JobCommission = { cents: number; source: 'paid' | 'planned' | 'estimate' } | { cents: null; source: 'unrecorded' }

/** Pure: gross profit in cents — contract minus every direct cost (dealer fee included once) minus commission. null when commission is unknown. */
export function jobProfitCents(input: { saleCents: number; directCostCents: number; commissionCents: number | null }): { profitCents: number; percent: number | null } | null {
  if (input.commissionCents == null) return null
  const profitCents = input.saleCents - input.directCostCents - input.commissionCents
  return { profitCents, percent: input.saleCents > 0 ? (profitCents / input.saleCents) * 100 : null }
}

export const COMMISSION_SOURCE_LABEL: Record<JobCommissionSource, string> = {
  paid: 'paid',
  planned: 'pays next week',
  estimate: 'estimate',
  unrecorded: 'paid outside the CRM — amount not recorded',
}
