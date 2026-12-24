import type { StatTile } from '@/components/ui/stat-tiles'
import { daysBetweenYmd, ymdInZone } from '@/lib/service-plans'
import { inWindow, type TickerWindows } from '@/lib/ticker-windows'

/**
 * The Quotes / Proposals ticker. Every number is counted from the rows the list already holds (the list API returns every proposal
 * the person may see, uncapped), so a tile and the view it opens are the same rows by construction:
 *  - sent this week   = sent_at in the week so far, against the same weekdays last week
 *  - drafts           = status draft right now (a point in time: no change line)
 *  - sent, waiting    = sent or viewed, not answered, deal still open (the "Sent, waiting on the customer" view)
 *  - accepted this week = accepted_at in the week so far, against last week; its dollar total shows only when `showMoney`
 * A proposal with no sent_at / accepted_at (older rows) is in no window, never guessed.
 */
export type PropRow = { status: string; deal_closed?: boolean; sent_at?: string | null; accepted_at?: string | null; total?: number | null }

/** Out with the customer and unanswered: opening it is not an answer. Never on a deal already won or lost (`closedDealIds`). */
export const WAITING_QUOTE_STATUSES: readonly string[] = ['sent', 'viewed']
/** THE waiting rule's status half, shared with the Dashboard and follow-up lists (lib/today.ts listUnsignedProposals). */
export const isWaiting = (p: { status: string; deal_closed?: boolean }) => WAITING_QUOTE_STATUSES.includes(p.status) && !p.deal_closed
export const sentSoFar = (p: PropRow, w: Pick<TickerWindows, 'weekStart' | 'soFarEnd'>) => inWindow(p.sent_at, w.weekStart, w.soFarEnd)
export const acceptedSoFar = (p: PropRow, w: Pick<TickerWindows, 'weekStart' | 'soFarEnd'>) => p.status === 'accepted' && inWindow(p.accepted_at, w.weekStart, w.soFarEnd)

export type PropStats = { sent: number; sentPrev: number; drafts: number; waiting: number; accepted: number; acceptedPrev: number; acceptedValue: number }

export function computeProposalStats(rows: readonly PropRow[], w: TickerWindows): PropStats {
  const s: PropStats = { sent: 0, sentPrev: 0, drafts: 0, waiting: 0, accepted: 0, acceptedPrev: 0, acceptedValue: 0 }
  for (const p of rows) {
    if (p.status === 'draft') s.drafts++
    if (isWaiting(p)) s.waiting++
    if (inWindow(p.sent_at, w.weekStart, w.soFarEnd)) s.sent++
    else if (inWindow(p.sent_at, w.prevWeekStart, w.prevSoFarEnd)) s.sentPrev++
    if (p.status === 'accepted') {
      if (inWindow(p.accepted_at, w.weekStart, w.soFarEnd)) { s.accepted++; s.acceptedValue += Number(p.total) || 0 }
      else if (inWindow(p.accepted_at, w.prevWeekStart, w.prevSoFarEnd)) s.acceptedPrev++
    }
  }
  return s
}

/** "Sent today / yesterday / N days ago", counted in days on the company's calendar (never 24-hour blocks); null if unreadable. */
export function daysSince(iso: string, today: string, timeZone: string): number | null {
  const at = new Date(iso)
  if (!Number.isFinite(at.getTime())) return null
  const days = daysBetweenYmd(ymdInZone(at, timeZone), today)
  return days >= 0 ? days : null
}

/** All-time total of the accepted rows the list holds (what the old summary card showed). Shown only to reports:financials holders. */
export function acceptedValueAllTime(rows: ReadonlyArray<{ status: string; total?: number | null }>): number {
  return rows.filter((p) => p.status === 'accepted').reduce((s, p) => s + (Number(p.total) || 0), 0)
}

const usd = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })

/** `word` = the company's word ("Proposal" / "Quote"). `stats` null = the week could not be loaded: dashes. `showMoney` false = no dollar figure anywhere. */
export function proposalTiles(stats: PropStats | null, word: string, showMoney: boolean, base = '/proposals'): StatTile[] {
  const lower = word.toLowerCase()
  const vs = 'vs last week'
  return [
    { key: 'sent', label: `${word}s sent this week`, shortLabel: 'Sent this week', value: stats ? stats.sent : null, compare: { current: stats ? stats.sent : null, previous: stats?.sentPrev, vs }, href: `${base}?view=sent_week` },
    { key: 'drafts', label: 'Drafts', value: stats ? stats.drafts : null, hint: `${lower}s not sent yet`, href: `${base}?view=drafts` },
    { key: 'waiting', label: 'Waiting on the customer', shortLabel: 'Waiting', value: stats ? stats.waiting : null, hint: 'no answer yet', href: `${base}?view=sent` },
    { key: 'accepted', label: 'Accepted this week', value: stats ? stats.accepted : null, hint: stats && showMoney ? usd(stats.acceptedValue) : undefined, compare: { current: stats ? stats.accepted : null, previous: stats?.acceptedPrev, vs }, href: `${base}?view=accepted_week` },
  ]
}

export const PROPOSAL_VIEW_PARAM = { open: 'sys:open', sent: 'sys:sent', accepted: 'sys:accepted', closed: 'sys:closed', drafts: 'sys:drafts', viewed: 'sys:viewed', declined: 'sys:declined', expired: 'sys:expired', sent_week: 'sys:sent_week', accepted_week: 'sys:accepted_week' } as const
export function proposalViewFromParam(v: string | null | undefined): string | undefined {
  return v && Object.prototype.hasOwnProperty.call(PROPOSAL_VIEW_PARAM, v) ? PROPOSAL_VIEW_PARAM[v as keyof typeof PROPOSAL_VIEW_PARAM] : undefined
}
