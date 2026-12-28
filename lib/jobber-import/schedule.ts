/**
 * Move from Jobber — a recurring job's schedule as a service plan's seasons. Pure and client-safe.
 *
 * Jobber's Recurring jobs report can carry a visit-frequency column ("How often visits are scheduled", optional, header
 * text not published — aliases in columns.ts). The schedule comes from, in order:
 *   1. that column, when it reads as a plan frequency ("Weekly", "Every 2 weeks", "Monthly on the 1st", "Every week on
 *      Monday"); the months still come from the Visits report when it was uploaded (a mowing job that only runs in summer);
 *   2. the Visits report: the gaps between the job's visit dates, month by month (weekly in summer and every 2 weeks in
 *      the shoulder months become two seasons), the usual weekday, the months with visits;
 *   3. words in the job title / line items ("weekly", "bi-weekly", "monthly");
 *   4. weekly, all year — and the plan says so ("check how often").
 * Every imported plan arrives PAUSED ("needs review"), so a wrong guess never puts a visit on anyone's calendar.
 */
import type { Season, ServiceFrequency } from '@/lib/service-plans'

export type InferredSchedule = {
  seasons: Season[]
  weekday: number | null
  source: 'column' | 'visits' | 'words' | 'default'
  /** Plain sentences for the "needs review" list. */
  notes: string[]
}

const DAY = 86_400_000
const toMs = (ymd: string) => Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10))
const pad = (n: number) => String(n).padStart(2, '0')
const LAST_DAY = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

function gapFrequency(days: number): ServiceFrequency {
  if (days <= 10) return 'weekly'
  if (days <= 20) return 'every_2_weeks'
  if (days <= 27) return 'every_4_weeks'
  if (days <= 35) return days === 28 ? 'every_4_weeks' : 'monthly'
  // About every 3 months (75–105 days) and about once a year (330–400 days); anything in between stays monthly.
  if (days >= 75 && days <= 105) return 'quarterly'
  if (days >= 330 && days <= 400) return 'yearly'
  return 'monthly'
}

/** A long gap (> 45 days) that is a real cadence: about quarterly or about yearly. Any other long gap is an off season. */
function isCadenceGap(days: number): boolean {
  return (days >= 75 && days <= 105) || (days >= 330 && days <= 400)
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2)
}

export function frequencyFromWords(text: string): ServiceFrequency | null {
  const t = text.toLowerCase()
  if (/\b(bi-?weekly|every (other|2nd|second|two|2) weeks?|fortnight)/.test(t)) return 'every_2_weeks'
  if (/\bevery (4|four) weeks?/.test(t)) return 'every_4_weeks'
  if (/\bquarterly|every (3|three) months?/.test(t)) return 'quarterly'
  if (/(^|[^-])\b(yearly|annual(ly)?)|once a year|every year/.test(t)) return 'yearly'
  if (/\bmonthly|every month|once a month/.test(t)) return 'monthly'
  if (/\bweekly|every week|once a week/.test(t)) return 'weekly'
  return null
}

const WEEKDAYS: Array<[RegExp, number]> = [
  [/\bsun(day)?s?\b/, 0],
  [/\bmon(day)?s?\b/, 1],
  [/\btue(s|sday)?s?\b/, 2],
  [/\bwed(nesday)?s?\b/, 3],
  [/\bthu(r|rs|rsday)?s?\b/, 4],
  [/\bfri(day)?s?\b/, 5],
  [/\bsat(urday)?s?\b/, 6],
]

/**
 * Jobber's visit-frequency cell → a plan frequency (+ weekday when it names one day). null = not something a plan can
 * hold ("Every 3 weeks", "Twice a week on Mon and Thu", "Daily", "Custom"): the caller falls back to the guess and says so.
 */
export function frequencyFromColumn(raw: string | null | undefined): { frequency: ServiceFrequency; weekday: number | null } | null {
  const t = (raw ?? '').toLowerCase().replace(/\s+/g, ' ').trim()
  if (!t) return null
  const days = WEEKDAYS.filter(([re]) => re.test(t)).map(([, d]) => d)
  if (days.length > 1) return null // several days a week is not one plan frequency
  // Several visits a week or a month is not one plan frequency ("every weekday" also contains "every week": refuse it first).
  if (/\b(daily|every day|each day|weekdays?|every weekday|business days?|twice|2x|3x|semi-?monthly|custom)\b/.test(t)) return null
  const weekday = days[0] ?? null
  const dayCount = /\bevery (\d+) days?\b/.exec(t)
  if (dayCount) {
    const n = Number(dayCount[1])
    const f: ServiceFrequency | null = n === 7 ? 'weekly' : n === 14 ? 'every_2_weeks' : n === 28 ? 'every_4_weeks' : null
    return f ? { frequency: f, weekday } : null
  }
  const weeks = /\bevery (\d+) weeks?\b/.exec(t)
  if (weeks) {
    const n = Number(weeks[1])
    const f: ServiceFrequency | null = n === 1 ? 'weekly' : n === 2 ? 'every_2_weeks' : n === 4 ? 'every_4_weeks' : null
    return f ? { frequency: f, weekday } : null
  }
  const months = /\bevery (\d+) months?\b/.exec(t)
  if (months) {
    const n = Number(months[1])
    const f: ServiceFrequency | null = n === 1 ? 'monthly' : n === 3 ? 'quarterly' : n === 12 ? 'yearly' : null
    return f ? { frequency: f, weekday: null } : null
  }
  if (/\bevery (3|three|6|six) weeks?\b|\bevery (2|two|6|six) months?\b/.test(t)) return null
  const f = frequencyFromWords(t)
  if (!f) return null
  return { frequency: f, weekday: f === 'weekly' || f === 'every_2_weeks' || f === 'every_4_weeks' ? weekday : null }
}

/** Every season set to one frequency; seasons that now touch (Apr–May weekly, Jun–Sep weekly) become one. */
function withFrequency(seasons: Season[], frequency: ServiceFrequency): Season[] {
  const out: Season[] = []
  for (const s of seasons) {
    const last = out[out.length - 1]
    const nextMonth = last ? (+last.to.slice(0, 2) % 12) + 1 : 0
    if (last && s.from === `${pad(nextMonth)}-01`) last.to = s.to
    else out.push({ ...s, frequency })
  }
  // Twelve months back to back → all year.
  const months = new Set<number>()
  for (const s of out) for (let m = +s.from.slice(0, 2), i = 0; i < 12; i++, m = (m % 12) + 1) {
    months.add(m)
    if (m === +s.to.slice(0, 2)) break
  }
  return months.size === 12 ? [{ from: '01-01', to: '12-31', frequency }] : out
}

/**
 * Seasons from visit dates ("YYYY-MM-DD", any order, duplicates ok). Months are calendar months; a month with visits but
 * no gap of its own takes the next month's frequency (or the previous one's). Consecutive months with the same frequency
 * become one season ("Apr 1 – Oct 31 weekly"); a year with visits every month is one all-year season.
 */
export function seasonsFromVisits(dates: string[]): { seasons: Season[]; weekday: number | null } | null {
  const days = Array.from(new Set(dates.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))).sort()
  if (days.length < 2) return null
  const gapsByMonth = new Map<number, number[]>()
  const gaps = days.slice(1).map((d, i) => Math.round((toMs(d) - toMs(days[i])) / DAY))
  // When every gap is long the visits ARE the cadence (every 3 months / yearly); otherwise a long gap is the off season.
  const allLong = gaps.every((g) => g > 45)
  for (let i = 1; i < days.length; i++) {
    const gap = gaps[i - 1]
    if (gap > 45 && !(allLong && isCadenceGap(gap))) continue // the off season (or a gap that is no known cadence), not a frequency
    const m = +days[i - 1].slice(5, 7)
    gapsByMonth.set(m, [...(gapsByMonth.get(m) ?? []), gap])
  }
  const active = new Set(days.map((d) => +d.slice(5, 7)))
  const freq = new Map<number, ServiceFrequency>()
  for (const m of Array.from(active)) {
    const g = gapsByMonth.get(m)
    if (g?.length) freq.set(m, gapFrequency(median(g)))
  }
  if (freq.size === 0) return null
  // Months with visits but no gap of their own: nearest month that has one (forward, then backward, wrapping).
  for (const m of Array.from(active)) {
    if (freq.has(m)) continue
    for (let step = 1; step <= 12; step++) {
      const fwd = ((m - 1 + step) % 12) + 1
      const back = ((m - 1 - step + 24) % 12) + 1
      const f = freq.get(fwd) ?? freq.get(back)
      if (f) {
        freq.set(m, f)
        break
      }
    }
  }
  // Walk the year starting after a month with no visits (so a Nov–Feb winter run stays one season).
  const months = Array.from({ length: 12 }, (_, i) => i + 1)
  const startAfter = months.find((m) => !active.has(m))
  const order = startAfter ? months.map((_, i) => ((startAfter + i) % 12) + 1) : months
  const runs: Array<{ from: number; to: number; frequency: ServiceFrequency }> = []
  for (const m of order) {
    const f = freq.get(m)
    if (!f) continue
    const last = runs[runs.length - 1]
    const prevMonth = ((m + 10) % 12) + 1
    if (last && last.to === prevMonth && last.frequency === f) last.to = m
    else runs.push({ from: m, to: m, frequency: f })
  }
  const seasons: Season[] =
    runs.length === 1 && active.size === 12
      ? [{ from: '01-01', to: '12-31', frequency: runs[0].frequency }]
      : runs.map((r) => ({ from: `${pad(r.from)}-01`, to: `${pad(r.to)}-${LAST_DAY[r.to - 1] === 29 ? 28 : LAST_DAY[r.to - 1]}`, frequency: r.frequency }))
  // Usual weekday = the most common one.
  const counts = new Array(7).fill(0)
  for (const d of days) counts[new Date(toMs(d)).getUTCDay()] += 1
  const top = Math.max(...counts)
  return { seasons, weekday: counts.indexOf(top) }
}

/**
 * The plan schedule for one recurring job. `column` = Jobber's visit-frequency cell (wins when it reads as a plan
 * frequency); `startDate` (YYYY-MM-DD) gives the weekday when nothing else does.
 */
export function inferSchedule(input: { visitDates: string[]; words: string; startDate: string | null; column?: string | null }): InferredSchedule {
  const fromVisits = seasonsFromVisits(input.visitDates)
  const startWeekday = input.startDate ? new Date(toMs(input.startDate)).getUTCDay() : null
  const columnText = (input.column ?? '').trim()
  const col = frequencyFromColumn(columnText)
  if (col) {
    return {
      seasons: fromVisits ? withFrequency(fromVisits.seasons, col.frequency) : [{ from: '01-01', to: '12-31', frequency: col.frequency }],
      weekday: col.weekday ?? fromVisits?.weekday ?? startWeekday,
      source: 'column',
      notes: [
        fromVisits
          ? `How often is Jobber’s “${columnText.slice(0, 60)}”; the months come from its visits — check them.`
          : `How often is Jobber’s “${columnText.slice(0, 60)}”, all year — set the months if it is seasonal.`,
      ],
    }
  }
  const unread = columnText ? [`Jobber says “${columnText.slice(0, 60)}” — that isn’t a plan setting here, so how often was guessed.`] : []
  if (fromVisits) {
    return {
      seasons: fromVisits.seasons,
      weekday: fromVisits.weekday ?? startWeekday,
      source: 'visits',
      notes: [...unread, `How often was worked out from ${new Set(input.visitDates).size} visits in Jobber — check it.`],
    }
  }
  const word = frequencyFromWords(input.words)
  if (word) {
    return {
      seasons: [{ from: '01-01', to: '12-31', frequency: word }],
      weekday: startWeekday,
      source: 'words',
      notes: [...unread, 'How often was read from the job’s name. Jobber’s export has no season — set the months if it isn’t all year.'],
    }
  }
  return {
    seasons: [{ from: '01-01', to: '12-31', frequency: 'weekly' }],
    weekday: startWeekday,
    source: 'default',
    notes: ['Jobber’s export doesn’t say how often — set to weekly, all year. Change it before turning the plan on.'],
  }
}
