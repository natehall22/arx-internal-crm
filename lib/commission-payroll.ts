import { roundMoney } from '@/lib/money'
import type { DealCommissionRoleParticipant } from '@/lib/payroll-export'

/** Org policy: total rep commissions + incentives cannot exceed this fraction of commission comp base. */
export const SALES_COMMISSION_POOL_RATE = 0.18

/**
 * Plan types whose ENTIRE payout is entered outside per-job commission math (period
 * hours, per-period sit/sale units) and must never be summed into
 * `scaleCommissionsToPool()` — doing so would shrink every percentage-plan rep's
 * scaled commission.
 *
 * `hybrid` was in this set and is not any more. It could not stay: a hybrid plan can
 * carry a `% of Sale` or `$ per Job` component, which is per-sale pay and belongs
 * inside the 18% cap alongside the closer and setter lines. The exclusion is now made
 * per COMPONENT instead of per plan type — `calculateCommissionFromPlanForSale()`
 * returns only a hybrid's per-sale components in `totalAmount` and reports
 * `countsTowardPoolCap`, so hourly/per-unit dollars still never touch the cap.
 *
 * Prefer `calc.countsTowardPoolCap` over this set in new payroll code.
 */
export const POOL_CAP_EXCLUDED_PLAN_TYPES = new Set(['hourly', 'unit_based'])

export function isPoolCapExcludedPlanType(planType: string | null | undefined): boolean {
  return POOL_CAP_EXCLUDED_PLAN_TYPES.has(String(planType || '').toLowerCase())
}

export function commissionPoolCap(compBase: number): number {
  return roundMoney(roundMoney(compBase) * SALES_COMMISSION_POOL_RATE)
}

export type CommissionPayrollSource = 'stored' | 'unavailable'

export type CommissionPayrollSnapshot = {
  preTaxSubtotal: number | null
  dealerFeeAmount: number
  compBase: number | null
  poolCap: number | null
  poolRate: number
  source: CommissionPayrollSource
  /** When we could not use proposal snapshot; UI should mention imprecision. */
  fallbackNote: string | null
}

type JobRow = {
  commission_pre_tax_subtotal?: number | null
  commission_comp_base?: number | null
  sale_amount?: number | null
  dealer_fee_amount?: number | null
}

/**
 * Build payroll-facing numbers for a production job.
 *
 * The base is read ONLY from `production_jobs.commission_comp_base`, which has exactly
 * one writer (lib/job-commission-base.ts: signed contract + signed change orders). There
 * is no fallback estimate any more — the old "sale amount minus dealer fee" guess was a
 * second definition of the base. A job without a stored base is `unavailable`, and
 * payroll skips it (`missing_commission_base`) until the data-health check gets it fixed.
 */
export function buildCommissionPayrollSnapshot(job: JobRow): CommissionPayrollSnapshot {
  const dealerFee = roundMoney(job.dealer_fee_amount ?? 0)
  const stored = job.commission_comp_base != null ? Number(job.commission_comp_base) : null

  if (stored != null && Number.isFinite(stored) && stored > 0) {
    const compBase = roundMoney(stored)
    return {
      preTaxSubtotal:
        job.commission_pre_tax_subtotal != null ? roundMoney(job.commission_pre_tax_subtotal) : null,
      dealerFeeAmount: dealerFee,
      compBase,
      poolCap: commissionPoolCap(compBase),
      poolRate: SALES_COMMISSION_POOL_RATE,
      source: 'stored',
      fallbackNote: null,
    }
  }

  return {
    preTaxSubtotal: null,
    dealerFeeAmount: dealerFee,
    compBase: null,
    poolCap: null,
    poolRate: SALES_COMMISSION_POOL_RATE,
    source: 'unavailable',
    fallbackNote: 'No commission base on file. It is set when the contract or a change order is signed.',
  }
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

/** Sales ÷ sits as a percent, one decimal (the close-rate bonus tiers read this). No sits = no rate. */
export function closingRatePct(sales: number, sits: number): number | null {
  return sits > 0 ? Math.round((sales / sits) * 1000) / 10 : null
}
