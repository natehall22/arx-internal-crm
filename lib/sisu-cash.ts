/**
 * Sisu cash and payroll — client-safe (no server imports). A cash heat win is paid ONLY as a pending payroll line the
 * owner approves when it was marked so the moment it qualified (`spiff_achievements.cash_on_payroll = true`: the migration
 * was applied and the company runs payroll in the CRM). Unmarked wins are listed on "Prizes to hand out"
 * (lib/sisu-handout.ts). There is no date cutoff: a win from before the deploy, or in a company that pays by hand, stays
 * payable by hand and is never placed on payroll.
 */

type Win = { qualified?: boolean | null; payout_amount?: number | string | null; cash_on_payroll?: boolean | null }

/**
 * A heat win somebody has to hand over themselves: a gift card, or cash not marked for payroll. A marked win is NEVER
 * one (it would be paid twice). Item prizes are handed out in the prize store; a shout-out has nothing to hand over.
 */
export function heatWinOwedByHand(win: Win, heat: { reward_type?: string | null } | null | undefined): boolean {
  if (win.qualified !== true || win.cash_on_payroll === true) return false
  return Number(win.payout_amount ?? 0) > 0 || heat?.reward_type === 'cash' || heat?.reward_type === 'gift_card'
}

/** The most a team contest's cash can cost: each place's per-member cash × the biggest picked team (everyone counts). */
export function teamCashCeiling(rewards: ReadonlyArray<{ cash: number | null }>, teamSizes: readonly number[]): number {
  const biggest = teamSizes.length ? Math.max(...teamSizes) : 0
  return Math.round(rewards.reduce((sum, r) => sum + (r.cash ?? 0), 0) * biggest * 100) / 100
}
