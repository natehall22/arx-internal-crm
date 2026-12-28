/**
 * The ticker's change line: "▲ 12% vs last week". ONE rule for every number tile (components/ui/stat-tiles.tsx).
 * The previous value always comes from the same loader / report with the earlier equal window (never a second definition).
 *  - previous unknown (null / undefined / not a number) -> no arrow at all, never a fake 0%
 *  - both 0, or the change rounds to under 0.5% -> flat, shown as "no change vs <period>"
 *  - previous 0 and current not 0 -> a percentage can't be computed: arrow + "up from 0" / "down from 0"
 *  - percentage = (current - previous) / |previous| rounded to a whole number (so a negative previous still reads right)
 *  - `lowerIsBetter` (late invoices, cancellations) flips which direction is good; flat is neither
 *  - `neutral` (a count of Cancelled or Lost records): the direction, never good or bad
 *  - `count` says how many more or fewer ("10 more than last week"), in words, neither good nor bad
 *  - `words` writes the direction out ("Up 12% vs Aug") for places that draw no arrow
 */
export type StatChange = {
  dir: 'up' | 'down' | 'flat'
  /** Whole-number percent, absolute value; null when it can't be computed (previous was 0). */
  pct: number | null
  /** true good, false bad, null neither (flat). */
  good: boolean | null
  text: string
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

export function computeStatChange(current: number | null | undefined, previous: number | null | undefined, opts: { vs?: string; lowerIsBetter?: boolean; words?: boolean; neutral?: boolean; /** "10 more than last week": the difference itself, never good or bad. `vs` is the period alone. */ count?: boolean } = {}): StatChange | null {
  if (!finite(current) || !finite(previous)) return null
  if (opts.count) {
    const by = current - previous
    const text = by === 0 ? `Same as ${opts.vs}` : `${Math.abs(by)} ${by > 0 ? 'more' : 'fewer'} than ${opts.vs}`
    return { dir: by === 0 ? 'flat' : by > 0 ? 'up' : 'down', pct: null, good: null, text }
  }
  const vs = opts.vs ? ` ${opts.vs}` : ''
  const flat = `${opts.words ? 'No' : 'no'} change${vs}`
  const word = (dir: 'up' | 'down') => (opts.words ? (dir === 'up' ? 'Up ' : 'Down ') : '')
  if (previous === 0) {
    if (current === 0) return { dir: 'flat', pct: 0, good: null, text: flat }
    const dir = current > 0 ? 'up' : 'down'
    return { dir, pct: null, good: opts.neutral ? null : (dir === 'up') !== !!opts.lowerIsBetter, text: `${opts.words ? word(dir).trim() : dir} from 0${vs}` }
  }
  const raw = ((current - previous) / Math.abs(previous)) * 100
  if (Math.abs(raw) < 0.5) return { dir: 'flat', pct: 0, good: null, text: flat }
  const dir = raw > 0 ? 'up' : 'down'
  const pct = Math.round(Math.abs(raw))
  return { dir, pct, good: opts.neutral ? null : (dir === 'up') !== !!opts.lowerIsBetter, text: `${word(dir)}${pct}%${vs}` }
}
