/** Client-safe half of lib/job-commission-actual.ts (the types, the labels and the profit arithmetic, integer cents). */

export type JobCommissionSource = 'paid' | 'planned' | 'estimate' | 'unrecorded'
/**
 * `unrecorded`: the job was paid outside the CRM (production_jobs.payroll_settled_externally_at) and nobody has recorded how much
 * (external_pay_records), nor that it was none (`isNoCommissionReason`). The amount is unknown, so there is no profit figure — never a planner estimate shown as paid.
 */
export type JobCommission = { cents: number; source: 'paid' | 'planned' | 'estimate' } | { cents: null; source: 'unrecorded' }

/** The words the owner's "No commission was paid on this job" stores as the settled-outside reason (lib/external-pay-records.ts). */
export const NO_COMMISSION_REASON = 'No commission was paid on this job'
/**
 * The owner's recorded decision that commission was $0 (any case): the button's exact sentence, or a reason that starts "No commission -" /
 * "No commission:" (how data fixes write it). Anything looser ("No commission recorded yet") is not a decision.
 */
export const isNoCommissionReason = (reason: string | null | undefined): boolean => {
  const text = (reason ?? '').trim()
  return text.toLowerCase() === NO_COMMISSION_REASON.toLowerCase() || /^no commission\s*[-\u2013\u2014:]/i.test(text)
}

/**
 * Pure: gross profit in cents: contract minus every direct cost (dealer fee included once) minus commission minus money given up on a job
 * closed short (lib/job-collection.ts `notCollectedCents`). null when commission is unknown. The percent stays a share of the contract.
 */
export function jobProfitCents(input: { saleCents: number; directCostCents: number; commissionCents: number | null; notCollectedCents?: number }): { profitCents: number; percent: number | null } | null {
  if (input.commissionCents == null) return null
  const profitCents = input.saleCents - input.directCostCents - input.commissionCents - (input.notCollectedCents ?? 0)
  return { profitCents, percent: input.saleCents > 0 ? (profitCents / input.saleCents) * 100 : null }
}

export const COMMISSION_SOURCE_LABEL: Record<JobCommissionSource, string> = {
  paid: 'paid',
  planned: 'pays next week',
  estimate: 'estimate',
  unrecorded: 'paid outside the CRM — amount not recorded',
}
