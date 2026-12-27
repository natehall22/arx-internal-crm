import type { StatTile } from '@/components/ui/stat-tiles'
import { inWindow, type TickerWindows } from '@/lib/ticker-windows'

/**
 * The Forms (/signing) ticker, counted from the signature requests the list below already holds (the newest page of them), so a tile
 * and the list it opens are the same rows by construction. When the page was full (there may be older ones) the counts say "+".
 * Waiting and stuck are points in time (no change line); sent and signed are the week so far against the same weekdays last week, on
 * the company calendar. No money.
 */
export type SigningRow = { status: string; created_at: string; completed_at?: string | null; expires_at?: string | null }

export const SIGNING_SHOW = ['waiting', 'sent_week', 'signed_week', 'stuck'] as const
export type SigningShow = (typeof SIGNING_SHOW)[number]
export function signingShowFromParam(v: string | null | undefined): SigningShow | null {
  return (SIGNING_SHOW as readonly string[]).includes(v ?? '') ? (v as SigningShow) : null
}

// A signature REQUEST is pending | completed | voided | declined (the database CHECK); "expired" is not a status, it is a pending request
// whose link ran out (expires_at in the past). Waiting = pending and still open; stuck = declined, or pending and expired.
const isExpired = (r: SigningRow, now: number) => r.status === 'pending' && !!r.expires_at && Date.parse(r.expires_at) < now
const isWaiting = (r: SigningRow, now: number) => r.status === 'pending' && !isExpired(r, now)
const isStuck = (r: SigningRow, now: number) => r.status === 'declined' || isExpired(r, now)

export function signingMatches(r: SigningRow, show: SigningShow | null, w: TickerWindows | null, now: number = Date.now()): boolean {
  switch (show) {
    case 'waiting': return isWaiting(r, now)
    case 'stuck': return isStuck(r, now)
    case 'sent_week': return !!w && inWindow(r.created_at, w.weekStart, w.soFarEnd)
    case 'signed_week': return !!w && r.status === 'completed' && inWindow(r.completed_at, w.weekStart, w.soFarEnd)
    default: return true
  }
}

export type SigningStats = { waiting: number; stuck: number; sent: number; sentPrev: number; signed: number; signedPrev: number }

export function computeSigningStats(rows: readonly SigningRow[], w: TickerWindows, now: number = Date.now()): SigningStats {
  const s: SigningStats = { waiting: 0, stuck: 0, sent: 0, sentPrev: 0, signed: 0, signedPrev: 0 }
  for (const r of rows) {
    if (isWaiting(r, now)) s.waiting++
    if (isStuck(r, now)) s.stuck++
    if (inWindow(r.created_at, w.weekStart, w.soFarEnd)) s.sent++
    else if (inWindow(r.created_at, w.prevWeekStart, w.prevSoFarEnd)) s.sentPrev++
    if (r.status === 'completed') {
      if (inWindow(r.completed_at, w.weekStart, w.soFarEnd)) s.signed++
      else if (inWindow(r.completed_at, w.prevWeekStart, w.prevSoFarEnd)) s.signedPrev++
    }
  }
  return s
}

/** `stats` null = the list or the week did not load: dashes. `capped` = the list was full, so these are a floor ("+"). */
export function signingTiles(stats: SigningStats | null, capped: boolean, base = '/signing'): StatTile[] {
  const vs = 'vs last week'
  const plus = capped ? '+' : ''
  const shown = (n: number | undefined) => (stats && n !== undefined ? `${n.toLocaleString('en-US')}${plus}` : null)
  return [
    { key: 'waiting', label: 'Waiting for a signature', value: shown(stats?.waiting), href: `${base}?show=waiting` },
    { key: 'sent', label: 'Sent this week', value: shown(stats?.sent), compare: capped ? undefined : { current: stats ? stats.sent : null, previous: stats?.sentPrev, vs }, href: `${base}?show=sent_week` },
    { key: 'signed', label: 'Signed this week', value: shown(stats?.signed), compare: capped ? undefined : { current: stats ? stats.signed : null, previous: stats?.signedPrev, vs }, href: `${base}?show=signed_week` },
    { key: 'stuck', label: 'Declined or expired', value: shown(stats?.stuck), tone: stats && stats.stuck > 0 ? 'warn' : undefined, phoneOrder: -1, href: `${base}?show=stuck` },
  ]
}
