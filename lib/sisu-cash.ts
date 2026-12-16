/**
 * Sisu cash and payroll — client-safe (no server imports). A cash heat win is paid ONLY as a pending payroll line the
 * owner approves when it was marked so the moment it qualified (`spiff_achievements.cash_on_payroll = true`: the migration
 * was applied and the company runs payroll in the CRM). The old manual payout paths must not show such a win as payable
 * (review M2: the heats Payout Queue CSV would otherwise pay it twice). There is no date cutoff: a win from before the
 * deploy, or in a company that pays by hand, stays payable by hand and is never placed on payroll.
 */

export const ON_PAYROLL_LABEL = 'On payroll — pending owner approval'

type Win = { qualified?: boolean | null; payout_amount?: number | string | null; cash_on_payroll?: boolean | null }

/** A heat win paid through payroll (never by hand): a qualified cash win marked `cash_on_payroll` when it qualified. */
export function heatWinOnPayroll(win: Win, heat: { reward_type?: string | null } | null | undefined): boolean {
  return win.qualified === true && win.cash_on_payroll === true && heat?.reward_type === 'cash' && Number(win.payout_amount ?? 0) > 0
}

/** One CSV field: quoted, quotes doubled, a leading formula character neutralised. */
export function csvField(raw: string | number | null | undefined): string {
  const s = String(raw ?? '')
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s
  return `"${safe.replace(/"/g, '""')}"`
}

/**
 * The heats Payout Queue export. A win on payroll keeps its row (so the list is complete) but its Payout cell is blank and
 * its Status says it is on payroll. Null when nothing is left to pay by hand (the screen hides the button).
 */
export function buildPayoutCsv<T extends Win & { user_id: string; spiff_program_id: string }>(
  wins: readonly T[],
  nameOf: (userId: string) => { name: string; role: string },
  heatOf: (heatId: string) => { name: string; reward_type?: string | null } | undefined
): string | null {
  const rows = wins.filter((w) => w.qualified)
  const payable = rows.filter((w) => !heatWinOnPayroll(w, heatOf(w.spiff_program_id)))
  if (payable.length === 0) return null
  const header = 'User Name,Role,Heat Name,Payout Amount,Status\n'
  const lines = rows.map((w) => {
    const heat = heatOf(w.spiff_program_id)
    const onPayroll = heatWinOnPayroll(w, heat)
    const who = nameOf(w.user_id)
    return [csvField(who.name), csvField(who.role), csvField(heat?.name ?? w.spiff_program_id), csvField(onPayroll ? '' : w.payout_amount ?? 0), csvField(onPayroll ? ON_PAYROLL_LABEL : 'Pay by hand')].join(',')
  })
  return header + lines.join('\n')
}

/** The most a team contest's cash can cost: each place's per-member cash × the biggest picked team (everyone counts). */
export function teamCashCeiling(rewards: ReadonlyArray<{ cash: number | null }>, teamSizes: readonly number[]): number {
  const biggest = teamSizes.length ? Math.max(...teamSizes) : 0
  return Math.round(rewards.reduce((sum, r) => sum + (r.cash ?? 0), 0) * biggest * 100) / 100
}
