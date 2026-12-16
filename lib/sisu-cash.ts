/**
 * Sisu cash and payroll — client-safe (no server imports). A cash heat win is paid ONLY as a pending payroll line the
 * owner approves when it was marked so the moment it qualified (`spiff_achievements.cash_on_payroll = true`: the migration
 * was applied and the company runs payroll in the CRM). The heats Payout Queue CSV export is retired (owner, 2026-12-16):
 * the on-screen Payout Queue lists marked wins as on payroll and unmarked ones as "pay by hand". There is no date cutoff: a win from before the
 * deploy, or in a company that pays by hand, stays payable by hand and is never placed on payroll.
 */

export const ON_PAYROLL_LABEL = 'On payroll — pending owner approval'

type Win = { qualified?: boolean | null; payout_amount?: number | string | null; cash_on_payroll?: boolean | null }

/** A heat win paid through payroll (never by hand): a qualified cash win marked `cash_on_payroll` when it qualified. */
export function heatWinOnPayroll(win: Win, heat: { reward_type?: string | null } | null | undefined): boolean {
  return win.qualified === true && win.cash_on_payroll === true && heat?.reward_type === 'cash' && Number(win.payout_amount ?? 0) > 0
}

/** The most a team contest's cash can cost: each place's per-member cash × the biggest picked team (everyone counts). */
export function teamCashCeiling(rewards: ReadonlyArray<{ cash: number | null }>, teamSizes: readonly number[]): number {
  const biggest = teamSizes.length ? Math.max(...teamSizes) : 0
  return Math.round(rewards.reduce((sum, r) => sum + (r.cash ?? 0), 0) * biggest * 100) / 100
}
