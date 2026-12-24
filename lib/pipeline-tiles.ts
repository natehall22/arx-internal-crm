import type { StatTile } from '@/components/ui/stat-tiles'
import type { TickerWindows } from '@/lib/ticker-windows'
import { customerViewPath } from '@/lib/customer-tiles'

/** The Customers page filtered to customers whose deal was won in a Won-tile window (`won` is only ever a won-tile key). */
export const customersWonPath = (win: 'won_week' | 'won_prev') => `${customerViewPath('customers')}&won=${win}`
export const isWonWindow = (v: unknown): v is 'won_week' | 'won_prev' => v === 'won_week' || v === 'won_prev'

/**
 * The Pipeline page's ticker tiles (Leads and Opportunities tabs): this company-calendar week so far against the same weekdays last
 * week (lib/ticker-windows.ts). The number AND the rows behind a tile come from ONE SQL definition (migration 202612040030,
 * public.pipeline_*_tiles), counted by /api/pipeline/stats; the list a tile opens filters on the same definition
 * (Leads: created_at or the ids from pipeline_lead_when_ids, Opportunities: the tile's ids). Counts only - no money.
 * `stats` null = could not load: dashes with no link, never a false 0.
 */
export type PipelineStats = Record<string, number>

export const LEAD_WHEN_KEYS = ['new_week', 'new_prev', 'appt_week', 'appt_prev', 'deal_week', 'deal_prev'] as const
export type LeadWhen = (typeof LEAD_WHEN_KEYS)[number]
export const DEAL_TILE_KEYS = ['quotes_week', 'quotes_prev', 'waiting', 'won_week', 'won_prev', 'lost_week', 'lost_prev'] as const
export type DealTile = (typeof DEAL_TILE_KEYS)[number]

export function isLeadWhen(v: string | null | undefined): v is LeadWhen {
  return (LEAD_WHEN_KEYS as readonly string[]).includes(String(v))
}
export function isDealTile(v: string | null | undefined): v is DealTile {
  return (DEAL_TILE_KEYS as readonly string[]).includes(String(v))
}

const VS = 'vs last week'
const plural = (word: string) => (/s$/i.test(word) ? word : `${word}s`)

/** The list's own chip / filter labels (a tile's name, in the company's words). */
export function leadWhenLabel(key: string, appts: string): string {
  switch (key) {
    case 'new_week': return 'New this week'
    case 'new_prev': return 'New last week'
    case 'appt_week': return `${appts} set this week`
    case 'appt_prev': return `${appts} set last week`
    case 'deal_week': return 'Became opportunities this week'
    case 'deal_prev': return 'Became opportunities last week'
    default: return key
  }
}
export function dealTileLabel(key: string, quote: string): string {
  switch (key) {
    case 'quotes_week': return `${plural(quote)} sent this week`
    case 'quotes_prev': return `${plural(quote)} sent last week`
    case 'waiting': return 'Waiting on the customer'
    case 'won_week': return 'Won this week'
    case 'won_prev': return 'Won last week'
    case 'lost_week': return 'Lost this week'
    case 'lost_prev': return 'Lost last week'
    default: return key
  }
}

/** Leads tab. `appts` = the company's plural word for its first visits (`appointmentsWord(profile.terms.inspection)`: roofing "Appointments"). */
export function leadTickerTiles(stats: PipelineStats | null, appts: string, base = '/leads'): StatTile[] {
  const n = (k: string) => (stats ? stats[k] ?? 0 : null)
  const tile = (key: string, label: string, cur: string, prev: string, when: LeadWhen): StatTile => ({
    key, label, value: n(cur), compare: { current: n(cur), previous: stats ? stats[prev] ?? 0 : null, vs: VS }, href: stats ? `${base}?when=${when}` : undefined,
  })
  return [
    tile('new', 'New leads this week', 'new_week', 'new_prev', 'new_week'),
    { key: 'not_contacted', label: 'Not contacted yet', value: n('not_contacted'), hint: 'status still new', tone: (stats?.not_contacted ?? 0) > 0 ? 'warn' : undefined, href: stats ? `${base}?status=new` : undefined },
    tile('appt', `${appts} set this week`, 'appt_week', 'appt_prev', 'appt_week'),
    tile('deal', 'Became opportunities this week', 'deal_week', 'deal_prev', 'deal_week'),
  ]
}

/** What each Leads tile filters the list on (and what `/api/leads?counts=tiles` counts for it). */
export const LEAD_TILE_FILTER: Record<string, { status: string; when: LeadWhen | '' }> = {
  new: { status: '', when: 'new_week' },
  not_contacted: { status: 'new', when: '' },
  appt: { status: '', when: 'appt_week' },
  deal: { status: '', when: 'deal_week' },
}

/** Opportunities tab. `quote` = the company's word for a quote (profile `proposal`). */
export function dealTickerTiles(stats: PipelineStats | null, quote: string, opts: { wonToCustomers?: boolean; base?: string } = {}): StatTile[] {
  const base = opts.base ?? '/opportunities'
  const n = (k: string) => (stats ? stats[k] ?? 0 : null)
  const href = (t: DealTile) => (stats ? `${base}?tile=${t}` : undefined)
  // Won deals live on the Customers page when the company sends them there (pipeline.wonToCustomers): the Won tile opens it on the
  // customers of exactly the deals it counted (same window, same SQL ids).
  const wonHref = (t: 'won_week' | 'won_prev') => (stats ? (opts.wonToCustomers ? customersWonPath(t) : href(t)) : undefined)
  const prev = (k: string) => (stats ? stats[k] ?? 0 : null)
  return [
    { key: 'quotes', label: `${plural(quote)} sent this week`, shortLabel: 'Sent this week', value: n('quotes_week'), compare: { current: n('quotes_week'), previous: prev('quotes_prev'), vs: VS }, href: href('quotes_week') },
    { key: 'waiting', label: 'Waiting on the customer', shortLabel: 'Waiting', value: n('waiting'), hint: `${quote.toLowerCase()} sent, no answer`, href: href('waiting') },
    { key: 'won', label: 'Won this week', value: n('won_week'), compare: { current: n('won_week'), previous: prev('won_prev'), vs: VS }, href: wonHref('won_week') },
    { key: 'lost', label: 'Lost this week', value: n('lost_week'), compare: { current: n('lost_week'), previous: prev('lost_prev'), vs: VS, lowerIsBetter: true }, href: href('lost_week') },
  ]
}

/**
 * The Leads list's filter for a tile: the half-open window [from, to) the SQL tile counts (this week so far / the same weekdays a week
 * earlier, lib/ticker-windows.ts). `created` filters leads.created_at directly; `appt` / `deal` are the ids of the leads whose first
 * appointment / first deal fell in it (public.pipeline_lead_when_ids), read once per request, never evaluated per row.
 */
export function leadWhenRange(when: LeadWhen, w: TickerWindows): { kind: 'created' | 'appt' | 'deal'; from: string; to: string } {
  const kind = when.startsWith('new') ? 'created' : when.startsWith('appt') ? 'appt' : 'deal'
  return when.endsWith('_prev') ? { kind, from: w.prevWeekStart, to: w.prevSoFarEnd } : { kind, from: w.weekStart, to: w.soFarEnd }
}
