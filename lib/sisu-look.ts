/**
 * How Sisu boards read (client-safe, display only): banner choice, short names, the top three, the next-step line and the
 * countdown. No counting and no ranking here: ranks and values arrive from `rankReps` and the contest rules.
 */
import type { ContestFormat } from '@/lib/sisu-contest-rules'
import { ordinal } from '@/lib/sisu-contest-rules'

export const BANNER_KEYS = ['trophy', 'stopwatch', 'head-to-head', 'podium', 'roofline', 'lawn', 'new-home', 'exterior-cleaning'] as const
export type BannerKey = (typeof BANNER_KEYS)[number]

/** The photo art of a company's trade, by industry profile id. Every other banner is trade-neutral. */
const TRADE_ART: Record<string, BannerKey> = {
  roofing: 'roofline',
  lawn_landscape: 'lawn',
  home_builder: 'new-home',
  exterior_cleaning: 'exterior-cleaning',
}
/** A day, allowing for the autumn clock change. */
const ONE_DAY_MS = 25 * 3_600_000

/**
 * The banner a contest gets by itself: the format first (rep vs rep, then anything one day or shorter), else the
 * company's trade, else the podium for a season or teams and the trophy for the rest.
 */
export function bannerFor(format: ContestFormat, trade: string | null | undefined, startsAt: string, endsAt: string): BannerKey {
  if (format === 'h2h') return 'head-to-head'
  if (Date.parse(endsAt) - Date.parse(startsAt) <= ONE_DAY_MS) return 'stopwatch'
  return TRADE_ART[trade ?? ''] ?? (format === 'season' || format === 'team' ? 'podium' : 'trophy')
}

/** The artwork (public/sisu/banners), 3:2 with the subject on the right and dark on the left. `width`: 800 or 1400. */
export const bannerArtUrl = (key: BannerKey, width: 800 | 1400): string => `/sisu/banners/${key}-${width}.webp`

/** "Marcus R." */
export function shortName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean)
  if (parts.length < 2) return parts[0] ?? 'Unknown'
  return `${parts[0]} ${parts[parts.length - 1].charAt(0).toUpperCase()}.`
}
export const firstName = (fullName: string): string => fullName.trim().split(/\s+/)[0] || 'Unknown'

/** `more`: the words for the next-step line when the short board word reads badly in a sentence. */
export type Unit = { one: string; many: string; more?: { one: string; many: string } }
export const BOARD_UNITS = {
  doors: { one: 'door', many: 'doors' },
  contacts: { one: 'contact', many: 'contacts' },
  set: { one: 'set', many: 'set', more: { one: 'appointment set', many: 'appointments set' } },
  sat: { one: 'sat', many: 'sat' },
  sales: { one: 'sale', many: 'sales' },
  points: { one: 'point', many: 'points' },
} satisfies Record<string, Unit>
export const unitWord = (unit: Unit, n: number): string => (n === 1 ? unit.one : unit.many)

export type Ranked = { id: string; name: string; value: number; rank: number }

/** Who stands on top: the first three places with something on the board. Nobody at 0 is ever crowned. */
export function topThree<T extends Ranked>(rows: readonly T[]): T[] {
  return rows.filter((r) => r.value > 0 && r.rank <= 3).sort((a, b) => a.rank - b.rank).slice(0, 3)
}

/**
 * The one line that says what to do next, from the board's own ranks and values. Someone with nobody behind them is told
 * the step only, never their place from the bottom. null = nothing useful to say.
 */
export function nextStep(rows: readonly Ranked[], meId: string, unit: Unit): { lead: string; rest: string } | null {
  const me = rows.find((r) => r.id === meId)
  if (!me || !rows.some((r) => r.value > 0)) return null
  const others = rows.filter((r) => r.id !== me.id)
  const words = unit.more ?? unit
  const word = (n: number) => (n === 1 ? words.one : words.many)
  const more = (n: number) => `${n.toLocaleString('en-US')} more ${word(n)}`
  const place = me.value > 0 && others.some((r) => r.value < me.value) ? `You’re ${ordinal(me.rank)}.` : ''
  const above = others.filter((r) => r.value > me.value).sort((a, b) => a.value - b.value)[0]
  if (above) {
    const gap = above.value - me.value
    const tie = unit.more ? 'to tie' : gap === 1 ? 'ties' : 'tie'
    return { lead: place, rest: `${more(gap)} ${tie} ${firstName(above.name)} for ${ordinal(above.rank)}.` }
  }
  const level = others.filter((r) => r.value === me.value)
  if (level.length) return { lead: `You’re tied for ${ordinal(me.rank)} with ${firstName(level[0].name)}${level.length > 1 ? ` and ${level.length - 1} more` : ''}.`, rest: `${more(1)} puts you ahead.` }
  const second = [...others].sort((a, b) => b.value - a.value)[0]
  if (!second) return null
  const lead = me.value - second.value
  return { lead: 'You’re 1st.', rest: `${lead.toLocaleString('en-US')} ${word(lead)} ahead of ${firstName(second.name)}.` }
}

/** Time left as boxes: days/hrs/min, or hrs/min/sec inside the last day of a short window. */
export function countdownParts(ms: number, seconds: boolean): Array<{ n: number; label: string }> {
  const s = Math.max(0, Math.floor(ms / 1000))
  const days = Math.floor(s / 86_400)
  const hrs = Math.floor((s % 86_400) / 3600)
  const min = Math.floor((s % 3600) / 60)
  if (seconds && days === 0) return [{ n: hrs, label: 'hrs' }, { n: min, label: 'min' }, { n: s % 60, label: 'sec' }]
  return [{ n: days, label: days === 1 ? 'day' : 'days' }, { n: hrs, label: 'hrs' }, { n: min, label: 'min' }]
}
