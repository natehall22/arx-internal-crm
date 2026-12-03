import type { StatTile } from '@/components/ui/stat-tiles'
import { inWindow, type TickerWindows } from '@/lib/ticker-windows'

/**
 * The Bonuses (approval) ticker, counted from the very bonus lines the screen lists (the same API the tabs use: every line the person
 * may see, a regional approver only their own team), so a tile and the tab it opens hold the same rows. Waiting and approved-not-paid
 * are points in time; "approved this week" is the week so far (by the day it was reviewed, on the company calendar) against the same
 * weekdays last week. The page itself is for payroll admins and regional approvers, who already see these amounts on every card.
 */
export type BonusRow = { status: 'pending_approval' | 'approved' | 'rejected' | 'paid'; amount: number; reviewed_at: string | null }

export const BONUS_SHOW = ['pending_approval', 'approved', 'approved_week'] as const
export type BonusShow = (typeof BONUS_SHOW)[number]
export function bonusShowFromParam(v: string | null | undefined): BonusShow | null {
  return (BONUS_SHOW as readonly string[]).includes(v ?? '') ? (v as BonusShow) : null
}

/** Approved (or since paid) and reviewed this week so far. */
export const bonusApprovedSoFar = (r: BonusRow, w: Pick<TickerWindows, 'weekStart' | 'soFarEnd'>) => (r.status === 'approved' || r.status === 'paid') && inWindow(r.reviewed_at, w.weekStart, w.soFarEnd)

export type BonusStats = { waiting: number; waitingCents: number; unpaid: number; unpaidCents: number; approved: number; approvedPrev: number }
const cents = (n: number) => Math.round((Number(n) || 0) * 100)

export function computeBonusStats(rows: readonly BonusRow[], w: TickerWindows): BonusStats {
  const s: BonusStats = { waiting: 0, waitingCents: 0, unpaid: 0, unpaidCents: 0, approved: 0, approvedPrev: 0 }
  for (const r of rows) {
    if (r.status === 'pending_approval') { s.waiting++; s.waitingCents += cents(r.amount) }
    if (r.status === 'approved') { s.unpaid++; s.unpaidCents += cents(r.amount) }
    if (r.status === 'approved' || r.status === 'paid') {
      if (inWindow(r.reviewed_at, w.weekStart, w.soFarEnd)) s.approved++
      else if (inWindow(r.reviewed_at, w.prevWeekStart, w.prevSoFarEnd)) s.approvedPrev++
    }
  }
  return s
}

const usd = (c: number) => (c / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })

/** `stats` null = the lines or the week did not load: dashes. */
export function bonusTiles(stats: BonusStats | null, base = '/admin/bonuses'): StatTile[] {
  return [
    { key: 'waiting', label: 'Waiting for approval', value: stats ? stats.waiting : null, hint: stats ? usd(stats.waitingCents) : undefined, tone: stats && stats.waiting > 0 ? 'warn' : undefined, href: `${base}?show=pending_approval` },
    { key: 'unpaid', label: 'Approved, not paid', value: stats ? stats.unpaid : null, hint: stats ? usd(stats.unpaidCents) : undefined, href: `${base}?show=approved` },
    { key: 'week', label: 'Approved this week', value: stats ? stats.approved : null, compare: { current: stats ? stats.approved : null, previous: stats?.approvedPrev, vs: 'vs last week' }, href: `${base}?show=approved_week` },
  ]
}
