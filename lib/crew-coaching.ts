/**
 * Team Coaching → Crews: how each own crew is doing, FAIR BY SIZE (pure, client-safe). Loader: lib/crew-coaching-db.ts.
 *
 * Never jobs a day alone. Every finished job / visit gets an EXPECTED crew time (man-hours) for its service and size; a month's
 * pace = Σ expected ÷ Σ actual over its jobs (sum over sum, never an average of averages). Expected comes from, in order:
 *   1. the company's own finished work of the same service and unit (a set-up part + a per-unit part, 20 jobs or more), from the
 *      OTHER crews when at least two of them have that many; else this crew's own months BEFORE the one judged;
 *   2. the estimated hours (a job's are crew man-hours; a VISIT's are clock time on site, as crew incentives read them), else the
 *      price book's crew hours per unit for a viewer with reports:financials only (cost-side: it could be worked back);
 *   3. nothing: the job is not judged, and the page says which size to add.
 * The answer is words ("Ahead of pace", "On pace", "Behind pace"), never a grade, points or a percent (owner, 2026-12-30), and it
 * moves off "On pace" only when that is more than chance (`standingOf`). Coaching only: nothing here feeds pay or commission.
 */
export type SizeUnit = 'sqft' | 'lf' | 'square' | 'pallet' | 'yard'

export type CrewUnit = {
  id: string
  crewId: string
  /** Company-local day the crew finished it. */
  day: string
  /** Same service = same yardstick. */
  typeKey: string
  /** The crew's man-seconds (the labor report's hours) and its wall-clock seconds on site. */
  manSeconds: number
  onSiteSeconds: number
  /** The crew's part of the job's hours (1 = the whole job). */
  share: number
  problem: null | 'no_time' | 'flagged' | 'running'
  /** Another crew or sub worked the job and did not clock: this crew's share is unknown. Counts in jobs a day, never judged. */
  otherUnclocked?: boolean
  size: { unit: SizeUnit; value: number } | null
  /** Expected man-hours of the WHOLE job from an estimate (used when nothing is learned). */
  /** `site` = the hours are clock time on site for this crew (a visit), not man-hours. */
  estimate: { hours: number; source: 'job' | 'price_book'; site?: boolean } | null
  /** "lawn" from "Lawn size"; null = say "job". */
  noun: string | null
  /** What to add when it has no size: "lawn size". */
  sizeName: string | null
  placeId: string | null
  place: string | null
}

export type CrewDay = {
  crewId: string
  day: string
  /** A forgotten, flagged or running clock that day: the day is not counted. */
  dirty: boolean
  /** Seconds: on jobs, between stops, on the clock before the first or after the last stop. Breaks are in none of them. */
  onJob: number
  between: number
  other: number
  /** Different stops clocked. */
  stops: number
  /** Stops that were on the schedule for the day (moved-off ones included). */
  planned: number
  weather: boolean
}

export type CrewInput = { id: string; name: string }

/** Expected ÷ actual. At or over `ahead` = Ahead of pace; under `behind` = Behind pace; between = On pace. */
export const PACE_BANDS = { ahead: 1.08, behind: 0.95 } as const
export type Standing = 'ahead' | 'on' | 'behind'
export const STANDING_WORD: Record<Standing, string> = { ahead: 'Ahead of pace', on: 'On pace', behind: 'Behind pace' }
/** Fewest finished jobs with time and size before anything is said. */
export const MIN_JOBS_TO_JUDGE = 10
/** Fewest finished jobs to learn a service's usual time from. */
export const MIN_JOBS_TO_LEARN = 20
/** How far past chance a pace must be before it moves the words or the arrow (played out in crew-coaching.test.ts). */
export const CHANCE_Z = 1.96

export const bandOf = (pace: number): Standing => (pace >= PACE_BANDS.ahead ? 'ahead' : pace >= PACE_BANDS.behind ? 'on' : 'behind')

const sum = <T,>(list: readonly T[], f: (x: T) => number) => list.reduce((t, x) => t + f(x), 0)

// ── The yardstick ──────────────────────────────────────────────────────────────────────────────────────────────────

export type Fit = { setup: number; perUnit: number; jobs: number; /** Spread of one job around the fit (share of it). */ spread: number }

/** hours = set-up + per unit × size, least squares, neither part negative. null under MIN_JOBS_TO_LEARN jobs. */
export function fitHours(samples: ReadonlyArray<{ size: number; hours: number }>): Fit | null {
  const list = samples.filter((s) => s.size > 0 && s.hours > 0)
  const n = list.length
  if (n < MIN_JOBS_TO_LEARN) return null
  const mx = sum(list, (s) => s.size) / n
  const my = sum(list, (s) => s.hours) / n
  const vx = sum(list, (s) => (s.size - mx) ** 2)
  const sizes = list.map((s) => s.size)
  let setup = 0
  let perUnit = my / mx
  // Jobs all about one size cannot tell set-up from per-unit: keep it proportional.
  if (vx > 0 && Math.max(...sizes) >= Math.min(...sizes) * 1.2) {
    const b = sum(list, (s) => (s.size - mx) * (s.hours - my)) / vx
    const a = my - b * mx
    if (b <= 0) [setup, perUnit] = [my, 0]
    else if (a > 0) [setup, perUnit] = [a, b]
  }
  const spread = Math.sqrt(sum(list, (s) => (s.hours / (setup + perUnit * s.size) - 1) ** 2) / (n - 1))
  return { setup, perUnit, jobs: n, spread }
}

export type Basis = 'other_crews' | 'own_earlier' | 'job' | 'price_book'
/** `seconds` = crew man-seconds. `site` = it came from clock time on site (scaled by the people actually on it). */
export type Expected = { seconds: number; basis: Basis; fit: Fit | null; key: string; site?: boolean }

const yardKey = (u: CrewUnit) => (u.size ? `${u.typeKey}|${u.size.unit}` : '')

/** The expected time of each of one crew's jobs. `judgedStart` = first day of the month being judged ("YYYY-MM-01"). */
export function expectedFor(all: readonly CrewUnit[], crewId: string, judgedStart: string): (u: CrewUnit) => Expected | null {
  // Whole jobs only teach (a job two crews split says nothing about either's full time).
  const pool = new Map<string, CrewUnit[]>()
  for (const u of all) {
    if (!u.size || u.problem || u.otherUnclocked || !(u.manSeconds > 0) || u.share < 0.95) continue
    const k = yardKey(u)
    const list = pool.get(k)
    if (list) list.push(u)
    else pool.set(k, [u])
  }
  const fits = new Map<string, { fit: Fit; basis: Basis } | null>()
  const learned = (k: string) => {
    let v = fits.get(k)
    if (v !== undefined) return v
    const samples = (list: CrewUnit[]) => fitHours(list.map((u) => ({ size: u.size!.value, hours: u.manSeconds / 3600 })))
    const list = pool.get(k) ?? []
    // Others teach only when at least two of them have enough: with one, a slow crew would make this one look ahead.
    const byCrew = new Map<string, number>()
    for (const u of list) if (u.crewId !== crewId) byCrew.set(u.crewId, (byCrew.get(u.crewId) ?? 0) + 1)
    const teachers = Array.from(byCrew.values()).filter((n) => n >= MIN_JOBS_TO_LEARN).length
    const others = teachers >= 2 ? samples(list.filter((u) => u.crewId !== crewId)) : null
    const own = others ? null : samples(list.filter((u) => u.crewId === crewId && u.day < judgedStart))
    v = others ? { fit: others, basis: 'other_crews' } : own ? { fit: own, basis: 'own_earlier' } : null
    fits.set(k, v)
    return v
  }
  return (u) => {
    if (u.otherUnclocked) return null
    const key = yardKey(u)
    const l = key ? learned(key) : null
    if (l) return { seconds: (l.fit.setup + l.fit.perUnit * u.size!.value) * 3600 * u.share, basis: l.basis, fit: l.fit, key }
    if (!u.estimate) return null
    // Clock time on site is compared with clock time on site: whoever and however many were there, the ratio is estimate ÷ on site.
    if (u.estimate.site) return u.onSiteSeconds > 0 ? { seconds: u.estimate.hours * 3600 * (u.manSeconds / u.onSiteSeconds), basis: u.estimate.source, fit: null, key, site: true } : null
    return { seconds: u.estimate.hours * 3600 * u.share, basis: u.estimate.source, fit: null, key }
  }
}

// ── Pace, standing, arrow ──────────────────────────────────────────────────────────────────────────────────────────

export type Judged = { u: CrewUnit; e: Expected }
export type Pace = {
  pace: number
  jobs: number
  /** Standard error of ln(pace) from the jobs themselves. */
  seJobs: number
  /** …and from how well the yardstick is known. */
  seYard: number
  /** Wall-clock seconds on site per judged job. */
  onSite: number
}

export function paceOf(list: readonly Judged[]): Pace | null {
  const n = list.length
  const e = sum(list, (j) => j.e.seconds)
  const a = sum(list, (j) => j.u.manSeconds)
  if (!n || !(e > 0) || !(a > 0)) return null
  const r = a / e
  const resid = list.map((j) => ({ day: j.u.day, x: j.u.manSeconds - r * j.e.seconds }))
  const byJob = n > 1 ? (n / (n - 1)) * sum(resid, (x) => x.x ** 2) : (a * a) / 4
  // Jobs of one day share that day's luck (weather, a truck down): count the days too, and take the wider of the two.
  const days = new Map<string, number>()
  for (const x of resid) days.set(x.day, (days.get(x.day) ?? 0) + x.x)
  const g = days.size
  const byDay = g >= 3 ? (g / (g - 1)) * sum(Array.from(days.values()), (x) => x ** 2) : 0
  const seJobs = Math.sqrt(Math.max(byJob, byDay)) / e / r
  const weights = new Map<string, { w: number; fit: Fit }>()
  for (const j of list) {
    if (!j.e.fit) continue
    const w = weights.get(j.e.key) ?? { w: 0, fit: j.e.fit }
    w.w += j.e.seconds / e
    weights.set(j.e.key, w)
  }
  const seYard = Math.sqrt(sum(Array.from(weights.values()), (w) => (w.w * w.fit.spread) ** 2 / w.fit.jobs))
  return { pace: e / a, jobs: n, seJobs, seYard, onSite: sum(list, (j) => j.u.onSiteSeconds) / n }
}

/**
 * The words: the band of the pace AFTER giving chance the benefit of the doubt, pulled toward "on pace" by CHANCE_Z standard errors.
 * So a crew working at the expected pace is called behind fewer than 1 month in 20 (crew-coaching.test.ts plays it out).
 */
export function standingOf(p: Pace | null): Standing | null {
  if (!p || p.jobs < MIN_JOBS_TO_JUDGE) return null
  const log = Math.log(p.pace)
  const margin = CHANCE_Z * Math.sqrt(p.seJobs ** 2 + p.seYard ** 2)
  return bandOf(Math.exp(log < 0 ? Math.min(0, log + margin) : Math.max(0, log - margin)))
}

export type Arrow = 'better' | 'same' | 'slower'
export const ARROW_WORD: Record<Arrow, string> = { better: 'Better than before', same: 'Same as before', slower: 'Slower than before' }
export const ARROW_SHAPE: Record<Arrow, string> = { better: '▲', same: '●', slower: '▼' }

/** Against the months before, on the same yardstick (so only the jobs' own noise counts). null = too few jobs on either side. */
export function arrowOf(now: Pace | null, before: Pace | null): Arrow | null {
  if (!now || !before || now.jobs < MIN_JOBS_TO_JUDGE || before.jobs < MIN_JOBS_TO_JUDGE) return null
  const change = Math.log(now.pace / before.pace)
  if (Math.abs(change) <= Math.max(0.05, CHANCE_Z * Math.sqrt(now.seJobs ** 2 + before.seJobs ** 2))) return 'same'
  return change > 0 ? 'better' : 'slower'
}

// ── A month ────────────────────────────────────────────────────────────────────────────────────────────────────────

export type MonthStats = {
  key: string
  label: string
  /** Finished jobs on counted days, and those days. */
  jobs: number
  days: number
  jobsPerDay: number | null
  /** Wall-clock minutes on site per job. */
  minutesPerJob: number | null
  /** Seconds a day. */
  onJob: number
  between: number
  other: number
  /** Seconds between one stop and the next. */
  perGap: number
  plannedPerDay: number | null
  timeOnJobs: number | null
  weatherDays: number
  /** Over the judged jobs: mean expected seconds a job (man-seconds; clock seconds when `bySite`), pace, and people on a job. */
  expected: number | null
  bySite: boolean
  crewSize: number | null
  pace: Pace | null
  /** Average size, when nearly every job is measured in the same unit. */
  size: { unit: SizeUnit; value: number } | null
  returns: number
}

export const monthName = (key: string) => new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' }).format(new Date(`${key}-15T12:00:00Z`))

/** One month, or several read as one (the months a figure is compared with). */
function monthStats(keys: readonly string[], units: readonly CrewUnit[], days: readonly CrewDay[], expect: (u: CrewUnit) => Expected | null, returns: number): MonthStats {
  const inMonth = units.filter((u) => keys.includes(u.day.slice(0, 7)))
  const allDays = days.filter((d) => keys.includes(d.day.slice(0, 7)))
  const clean = allDays.filter((d) => !d.dirty && d.onJob > 0)
  const cleanDays = new Set(clean.map((d) => d.day))
  const good = inMonth.filter((u) => !u.problem && u.manSeconds > 0)
  const counted = good.filter((u) => cleanDays.has(u.day))
  const judged: Judged[] = []
  for (const u of good) {
    const e = expect(u)
    if (e) judged.push({ u, e })
  }
  const n = clean.length
  const perDay = (f: (d: CrewDay) => number) => (n ? sum(clean, f) / n : 0)
  const gaps = sum(clean, (d) => Math.max(0, d.stops - 1))
  const onSite = sum(good, (u) => u.onSiteSeconds)
  const man = sum(good, (u) => u.manSeconds)
  const dayLen = sum(clean, (d) => d.onJob + d.between + d.other)
  const byUnit = new Map<SizeUnit, CrewUnit[]>()
  for (const u of good) if (u.size) byUnit.set(u.size.unit, [...(byUnit.get(u.size.unit) ?? []), u])
  const main = Array.from(byUnit.entries()).sort((a, b) => b[1].length - a[1].length)[0]
  const planned = sum(clean, (d) => d.planned)
  const bySite = judged.filter((j) => j.e.site).length > judged.length / 2
  const withData = keys.filter((k) => clean.some((d) => d.day.startsWith(k)))
  const span = withData.length ? withData : keys
  return {
    key: keys[keys.length - 1],
    label: span.length > 1 ? `${monthName(span[0])} to ${monthName(span[span.length - 1])}` : monthName(span[0]),
    jobs: counted.length,
    days: n,
    jobsPerDay: n ? counted.length / n : null,
    minutesPerJob: good.length ? onSite / good.length / 60 : null,
    onJob: perDay((d) => d.onJob),
    between: perDay((d) => d.between),
    other: perDay((d) => d.other),
    perGap: gaps ? sum(clean, (d) => d.between) / gaps : 0,
    plannedPerDay: n && planned ? planned / n : null,
    timeOnJobs: dayLen > 0 ? sum(clean, (d) => d.onJob) / dayLen : null,
    weatherDays: allDays.filter((d) => d.weather).length / keys.length,
    expected: judged.length ? sum(judged, (j) => (bySite ? (j.e.seconds * j.u.onSiteSeconds) / j.u.manSeconds : j.e.seconds)) / judged.length : null,
    bySite,
    crewSize: !bySite && onSite > 0 ? man / onSite : null,
    pace: paceOf(judged),
    size: main && main[1].length >= 0.8 * good.length ? { unit: main[0], value: sum(main[1], (u) => u.size!.value) / main[1].length } : null,
    returns,
  }
}

// ── Words ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export function durationWords(seconds: number): string {
  const min = Math.round(seconds / 60)
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'}`
  const h = Math.floor(min / 60)
  return min % 60 ? `${h} hr ${min % 60}` : `${h} hr`
}
export const oneDecimal = (n: number) => n.toFixed(1).replace(/\.0$/, '')
const SIZE_WORD: Record<SizeUnit, string> = { sqft: 'sq ft', lf: 'linear ft', square: 'squares', pallet: 'pallets', yard: 'cubic yards' }
const SIZE_ONE: Record<SizeUnit, string> = { sqft: 'sq ft', lf: 'linear ft', square: 'square', pallet: 'pallet', yard: 'cubic yard' }
export const sizeText = (s: { unit: SizeUnit; value: number }) => `${(s.value >= 1000 ? Math.round(s.value / 100) * 100 : Math.round(s.value * 10) / 10).toLocaleString('en-US')} ${SIZE_WORD[s.unit]}`
const plural = (noun: string, n: number | string) => (String(n) === '1' ? noun : `${noun}s`)
const perDayWords = (n: number, noun: string) => `${oneDecimal(n)} ${plural(noun, oneDecimal(n))} a day`

const enough = (m: MonthStats) => m.days >= 3 && m.jobs >= 5 && !!m.jobsPerDay

type Cause = 'size' | 'time' | 'crew' | 'between' | 'other' | 'day'

/**
 * Why jobs a day moved against the months before (the same ones the arrow uses): the one part that matters most. It never says
 * what the card's word or arrow does not: a longer / shorter time a job only with that arrow, and a crew behind pace is
 * explained by time or size only (the box is about time).
 */
export function whyLine(now: MonthStats, base: MonthStats, noun = 'job', card: { arrow: Arrow | null; standing: Standing | null } = { arrow: null, standing: null }): string | null {
  if (!enough(now) || !enough(base)) return null
  const head = `${now.label}: ${perDayWords(now.jobsPerDay!, noun)}, ${base.label}: ${oneDecimal(base.jobsPerDay!)}.`
  const change = Math.log(now.jobsPerDay! / base.jobsPerDay!)
  if (Math.abs(change) < 0.1) {
    if (!card.arrow || card.arrow === 'same') return `${head} About the same.`
    return `${head} About the same number a day, but each ${noun} took ${card.arrow === 'slower' ? 'longer' : 'less time'} for its size.`
  }
  const down = change < 0
  const causes: Array<{ cause: Cause; effect: number }> = []
  const sized = !!(now.expected && base.expected && now.pace && base.pace)
  if (sized) {
    causes.push({ cause: 'size', effect: -Math.log(now.expected! / base.expected!) })
    causes.push({ cause: 'time', effect: Math.log(now.pace!.pace / base.pace!.pace) })
    if (now.crewSize && base.crewSize) causes.push({ cause: 'crew', effect: Math.log(now.crewSize / base.crewSize) })
  } else if (now.minutesPerJob && base.minutesPerJob) {
    causes.push({ cause: 'time', effect: -Math.log(now.minutesPerJob / base.minutesPerJob) })
  }
  // Time on jobs a day = the day − between stops − before and after.
  const length = (m: MonthStats) => m.onJob + m.between + m.other
  const on = (now.onJob + base.onJob) / 2
  if (on > 0) {
    causes.push({ cause: 'day', effect: (length(now) - length(base)) / on })
    causes.push({ cause: 'between', effect: -(now.between - base.between) / on })
    causes.push({ cause: 'other', effect: -(now.other - base.other) / on })
  }
  const agrees = (c: Cause) => (c !== 'time' || card.arrow === (down ? 'slower' : 'better')) && (card.standing !== 'behind' || c === 'time' || c === 'size')
  const moved = causes.filter((c) => (down ? c.effect < -0.05 : c.effect > 0.05)).sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect))
  const top = moved.find((c) => agrees(c.cause))
  if (!top) return moved.length ? head : `${head} No one thing explains it.`
  const sameSize = sized && Math.abs(Math.log(now.expected! / base.expected!)) < 0.1
  const lead = sameSize ? `Same size ${noun}s, ${down ? 'but' : 'and'} ` : ''
  const say = (s: string) => `${head} ${lead ? lead + s : s.charAt(0).toUpperCase() + s.slice(1)}`
  // Fewer stops on the schedule, and they finished what was there.
  if (down && now.plannedPerDay && base.plannedPerDay && now.plannedPerDay < 0.85 * base.plannedPerDay && now.jobsPerDay! >= 0.9 * now.plannedPerDay && (top.cause === 'day' || top.cause === 'other' || top.cause === 'between')) {
    return `${head} Fewer stops were on the schedule: ${oneDecimal(now.plannedPerDay)} a day, against ${oneDecimal(base.plannedPerDay)} in ${base.label}.`
  }
  switch (top.cause) {
    case 'size': {
      const ratio = now.expected! / base.expected!
      const standing = card.standing
      const then = !standing ? '' : standing === 'on' ? ' For their size this crew was right on pace.' : standing === 'ahead' ? ' For their size this crew was ahead of pace.' : ' They were also behind pace for their size.'
      return `${head} The ${now.label} ${noun}s were ${Math.round(Math.abs(ratio - 1) * 100)}% ${ratio > 1 ? 'bigger' : 'smaller'}.${then}`
    }
    case 'time': {
      // Minutes on site the size does not explain: actual, against what this month's size would have taken at the other month's pace.
      const minutes = sized ? now.pace!.onSite * Math.abs(1 - now.pace!.pace / base.pace!.pace) : Math.abs(now.minutesPerJob! - base.minutesPerJob!) * 60
      return say(`each ${noun} took ${durationWords(minutes)} ${down ? 'longer' : 'less'}${sized ? ' for its size' : ''}.`)
    }
    case 'between':
      return say(`${durationWords(Math.abs(now.between - base.between))} ${down ? 'more' : 'less'} a day between stops.`)
    case 'other':
      return say(`${durationWords(Math.abs(now.other - base.other))} ${down ? 'more' : 'less'} a day on the clock before the first stop or after the last.`)
    case 'crew':
      return say(`the crew was ${down ? 'smaller' : 'bigger'}: ${oneDecimal(now.crewSize!)} people a ${noun}, against ${oneDecimal(base.crewSize!)}.`)
    case 'day':
      return say(
        `the days were ${down ? 'shorter' : 'longer'}: ${durationWords(length(now))} on the clock, against ${durationWords(length(base))}.${down && now.weatherDays > base.weatherDays ? ` ${now.weatherDays} ${plural('day', now.weatherDays)} had stops moved for weather.` : ''}`
      )
  }
}

/**
 * For a crew at or ahead of pace: where one more job a day would come from, or that the schedule is the limit. null = no one part
 * of the day holds it (then nothing is said). Never longer hours, never fewer breaks.
 */
export function roomLine(m: MonthStats, noun: string, self: boolean): string | null {
  if (!enough(m) || !m.minutesPerJob) return null
  if (m.plannedPerDay && m.jobsPerDay! >= 0.95 * m.plannedPerDay) {
    const on = oneDecimal(m.plannedPerDay)
    return `The crew isn’t the limit, the schedule is: about ${on} ${plural('stop', on)} a day ${on === '1' ? 'was' : 'were'} on it and they finished ${oneDecimal(m.jobsPerDay!)}.`
  }
  const need = m.minutesPerJob * 60 + m.perGap
  if (need > 4 * 3600) return null
  const needs = `One more ${noun} a day needs about ${durationWords(need)}.`
  const less = `Cutting about ${durationWords(Math.ceil(need / 300) * 300)} of that could make room for one more.`
  const spend = self ? 'You spend' : 'This crew spends'
  // A part of the day can give up to about 60% of itself.
  if (m.between * 0.6 >= need) return `${needs} ${spend} ${durationWords(m.between)} a day between stops. ${less}`
  if (m.other * 0.6 >= need) return `${needs} ${spend} ${durationWords(m.other)} a day on the clock before the first stop or after the last. ${less}`
  if ((m.between + m.other) * 0.6 >= need) return `${needs} ${spend} ${durationWords(m.between + m.other)} a day between stops and before or after them. ${less}`
  return null
}

/** Did return visits rise by more than luck? (Binomial: this month's share of the jobs against its share of the returns.) */
export function riseBeyondChance(now: number, nowJobs: number, before: number, beforeJobs: number): boolean {
  if (now < 2 || !(nowJobs > 0) || !(beforeJobs > 0)) return false
  const n = now + before
  const q = nowJobs / (nowJobs + beforeJobs)
  let term = (1 - q) ** n
  let under = 0
  for (let k = 0; k < now; k++) {
    under += term
    term *= ((n - k) / (k + 1)) * (q / (1 - q))
  }
  return 1 - under <= 0.05
}

/** "1 hr", "45 minutes": to the nearest 5 minutes. */
const about = (seconds: number) => durationWords(Math.max(1, Math.round(seconds / 300)) * 300)

// ── A crew's card ──────────────────────────────────────────────────────────────────────────────────────────────────

export type CrewCard = {
  id: string
  name: string
  /** "lawn", or "job". */
  noun: string
  /** This month so far. */
  month: { label: string; jobs: number; jobsPerDay: number | null; minutesPerJob: number | null; timeOnJobs: number | null }
  /** `word` null = not enough to say. `time` is the plain number beside it, as time only. */
  pace: { standing: Standing | null; word: string; time: string | null; note: string | null }
  arrow: Arrow | null
  why: string | null
  /** null = nothing for the crew to do yet (the note says what is being waited for). */
  box: { title: 'Work on this' | 'Keep doing this'; lines: string[] } | null
  /** `size` = the line under the bar; null when it is the same every month. */
  chart: Array<{ key: string; label: string; jobs: number; jobsPerDay: number | null; size: string | null }>
  basis: string | null
  /** With one or two own crews: they are compared with their own past. */
  ownPast: string | null
  returns: string | null
  leftOut: string | null
  /** Jobs that cannot be judged: which size to add, and where (`places` empty for a viewer without the labor report). */
  needsSize: { text: string; places: Array<{ id: string; label: string }> } | null
}

function basisLine(judged: readonly Judged[]): string | null {
  if (!judged.length) return null
  const count = new Map<Basis, number>()
  for (const j of judged) count.set(j.e.basis, (count.get(j.e.basis) ?? 0) + 1)
  const [basis, n] = Array.from(count.entries()).sort((a, b) => b[1] - a[1])[0]
  const main = judged.find((j) => j.e.basis === basis)!
  const unit = main.u.size ? SIZE_ONE[main.u.size.unit] : ''
  const fits = new Map(judged.filter((j) => j.e.basis === basis && j.e.fit).map((j) => [j.e.key, j.e.fit!.jobs]))
  const learned = sum(Array.from(fits.values()), (x) => x)
  const words: Record<Basis, string> = {
    other_crews: `set-up time plus time per ${unit}, learned from ${learned} finished jobs by your other crews`,
    own_earlier: `set-up time plus time per ${unit}, learned from ${learned} of this crew’s own earlier jobs (fewer than two other crews have enough)`,
    job: `the hours estimated on each ${main.e.site ? 'visit' : 'job'}`,
    price_book: 'the price book’s labor hours per unit',
  }
  const rest = judged.length - n
  return `Expected time: ${words[basis]}.${rest ? ` ${rest} other ${plural('job', rest)} used another measure.` : ''}`
}

const PROBLEM_WORDS = { no_time: 'no clock time', flagged: 'clock entry needs a look', running: 'clock still running' } as const

/**
 * The six bars. The size is written under a bar only where it changes from the month with work before it, and nothing is
 * written under the months before the crew's first one.
 */
function chartOf(months: readonly MonthStats[]): CrewCard['chart'] {
  const NONE = 'Size not added'
  const under = (m: MonthStats) =>
    m.jobsPerDay === null ? 'Nothing clocked' : m.size ? `Average size ${sizeText(m.size)}` : m.expected ? `About ${about(m.expected)} ${m.bySite ? 'on site' : 'of crew time'} each` : NONE
  let last: string | null = null
  const lines = months.map((m) => {
    const line = under(m)
    if (m.jobsPerDay === null) return last === null ? null : line
    const changed = line !== last
    last = line
    return changed ? line : null
  })
  return months.map((m, i) => ({
    key: m.key,
    label: monthName(m.key).slice(0, 3),
    jobs: m.jobs,
    jobsPerDay: m.jobsPerDay === null ? null : Math.round(m.jobsPerDay * 10) / 10,
    size: lines[i],
  }))
}

/** "3 jobs left out in August: another crew’s time isn’t clocked." null = none. */
function leftOutLine(units: readonly CrewUnit[], month: string): string | null {
  const left = new Map<keyof typeof PROBLEM_WORDS, number>()
  let unshared = 0
  for (const u of units) {
    if (!u.day.startsWith(month)) continue
    if (u.problem) left.set(u.problem, (left.get(u.problem) ?? 0) + 1)
    else if (u.otherUnclocked && u.manSeconds > 0) unshared++
  }
  const count = sum(Array.from(left.values()), (x) => x) + unshared
  if (!count) return null
  const reasons = Array.from(left.entries()).map(([k, n]) => `${n} ${PROBLEM_WORDS[k]}`)
  const OTHER_CREW = 'another crew’s time isn’t clocked'
  if (unshared) reasons.push(reasons.length ? `${unshared} where ${OTHER_CREW}` : OTHER_CREW)
  return `${count} ${plural('job', count)} left out in ${monthName(month)}: ${reasons.join(', ')}.`
}

export function crewCard(p: {
  crew: CrewInput
  /** Every own crew's jobs (the yardstick is made of them). */
  units: readonly CrewUnit[]
  days: readonly CrewDay[]
  /** Return visits of this crew by month key. */
  returns: ReadonlyMap<string, number>
  /** Six month keys "YYYY-MM", oldest first; the last is this month. */
  months: readonly string[]
  /** The viewer leads this crew: "You spend…". */
  self: boolean
  /** The viewer may open the labor report: they get the list of addresses, others the count. */
  addresses?: boolean
  /** How many own crews the company has. */
  crewCount?: number
}): CrewCard {
  const mine = p.units.filter((u) => u.crewId === p.crew.id)
  const days = p.days.filter((d) => d.crewId === p.crew.id)
  const current = p.months[p.months.length - 1]
  const previous = p.months[p.months.length - 2]
  const statsFor = (judgedKey: string) => {
    const expect = expectedFor(p.units, p.crew.id, `${judgedKey}-01`)
    return { expect, months: p.months.map((k) => monthStats([k], mine, days, expect, p.returns.get(k) ?? 0)) }
  }
  // The month judged: this one once it has enough jobs, else last month when that one has.
  let judgedKey = current
  let s = statsFor(current)
  const jobsAt = (x: typeof s, key: string) => x.months.find((m) => m.key === key)?.pace?.jobs ?? 0
  if (previous && jobsAt(s, current) < MIN_JOBS_TO_JUDGE) {
    const back = statsFor(previous)
    if (jobsAt(back, previous) >= MIN_JOBS_TO_JUDGE) [judgedKey, s] = [previous, back]
  }
  const at = p.months.indexOf(judgedKey)
  const judged = s.months[at]
  const now = s.months[s.months.length - 1]

  const nouns = new Map<string, number>()
  for (const u of mine) if (u.noun) nouns.set(u.noun, (nouns.get(u.noun) ?? 0) + 1)
  const top = Array.from(nouns.entries()).sort((a, b) => b[1] - a[1])[0]
  const noun = top && top[1] >= 0.8 * mine.length ? top[0] : 'job'

  const inJudged = mine.filter((u) => u.day.startsWith(judgedKey))
  const judgedList: Judged[] = []
  // Two different reasons a job is not judged: it has no size, or it has one and there is no history to hold it against.
  const unsized: CrewUnit[] = []
  let waiting = 0
  for (const u of inJudged) {
    if (u.problem || u.otherUnclocked || !(u.manSeconds > 0)) continue
    const e = s.expect(u)
    if (e) judgedList.push({ u, e })
    else if (u.size) waiting++
    else unsized.push(u)
  }

  // Return visits: a fast month with more of them is not praised.
  const before = s.months.slice(Math.max(0, at - 3), at)
  const earlierJobs = sum(before, (m) => m.jobs)
  const earlierReturns = sum(before, (m) => m.returns)
  const moreReturns = riseBeyondChance(judged.returns, judged.jobs, earlierReturns, earlierJobs)

  let standing = standingOf(judged.pace)
  if (moreReturns && standing === 'ahead') standing = 'on'
  const jobsWithSize = judged.pace?.jobs ?? 0
  const from = judgedKey === current ? '' : `From ${judged.label}: ${now.label} has ${now.pace?.jobs ?? 0} of the ${MIN_JOBS_TO_JUDGE} finished jobs it takes. `
  const noHistory = !standing && jobsWithSize < MIN_JOBS_TO_JUDGE && waiting > 0 && waiting >= unsized.length
  const history = `${unsized.length ? '' : 'Sizes are in. '}It takes ${MIN_JOBS_TO_LEARN} finished ${noun}s from earlier months to know this crew’s usual time.`
  let pace: CrewCard['pace']
  // Minutes on site a job, and what its size calls for: the two numbers of the time line and of the box.
  const actual = judged.pace ? Math.round(judged.pace.onSite / 60) : 0
  const expected = judged.pace ? Math.round((judged.pace.onSite * judged.pace.pace) / 60) : 0
  if (standing) {
    const under = actual < 60 && expected < 60 ? `${expected}` : durationWords(expected * 60)
    const close = !moreReturns && standing !== bandOf(judged.pace!.pace) ? 'The difference is within chance.' : ''
    const note = [from.trim(), moreReturns ? 'Return visits went up, so speed is not praised.' : '', close].filter(Boolean).join(' ')
    pace = { standing, word: STANDING_WORD[standing], time: `${durationWords(actual * 60)} a ${noun}. About ${under} expected for this size.`, note: note || null }
  } else {
    pace = {
      standing: null,
      word: 'Not enough to say yet',
      time: null,
      note: noHistory ? history : unsized.length > jobsWithSize ? 'Can’t judge the size of most of these jobs yet.' : `It takes ${MIN_JOBS_TO_JUDGE} finished jobs with clock time and a size; ${judged.label} has ${jobsWithSize}.`,
    }
  }

  // The three months before: one yardstick for the arrow and for the sentence.
  const beforeKeys = before.map((m) => m.key)
  const beforeList: Judged[] = []
  for (const u of mine) {
    if (u.problem || !(u.manSeconds > 0) || !beforeKeys.includes(u.day.slice(0, 7))) continue
    const e = s.expect(u)
    if (e) beforeList.push({ u, e })
  }
  const arrow = arrowOf(judged.pace, paceOf(beforeList))
  const base = beforeKeys.length ? monthStats(beforeKeys, mine, days, s.expect, earlierReturns) : null
  const why = base ? whyLine(judged, base, noun, { arrow, standing }) : null

  // ONE message.
  const slow = standing === 'behind'
  let line: string | null
  if (moreReturns) line = `Return visits went up: ${judged.returns} in ${judged.label}. Get the work right first, then speed.`
  else if (noHistory) line = null
  else if (!standing && inJudged.length && inJudged.every((u) => u.otherUnclocked && !u.problem)) line = 'Have the other crew clock in too, so this crew’s part can be judged.'
  else if (!standing) line = unsized.length > jobsWithSize ? `Add the sizes listed below, so each ${noun} can be judged fairly.` : 'Clock in and out at every stop, so each job has its time.'
  else if (slow) {
    const need = (judged.minutesPerJob ?? 0) * 60 + judged.perGap
    const free = judged.onJob * (1 - judged.pace!.pace)
    const booked = !!judged.plannedPerDay && (judged.jobsPerDay ?? 0) >= 0.95 * judged.plannedPerDay
    line = `Each ${noun} is taking about ${durationWords(Math.max(1, actual - expected) * 60)} longer than expected.`
    if (need > 0 && free >= need && !booked) line += ` Cutting about ${about(need)} of that could make room for one more.`
    line += ' Ride along on one and see where the time goes.'
  } else {
    line = [`Each ${noun} is taking about what its size calls for, or less.`, roomLine(judged, noun, p.self)].filter(Boolean).join(' ')
  }

  // What was left out of the month judged, and of this month too when an earlier one is being read (that is often why).
  const leftOut = Array.from(new Set([judgedKey, current]))
    .map((k) => leftOutLine(mine, k))
    .filter(Boolean)
    .join(' ')

  const places = new Map<string, string>()
  for (const u of unsized) places.set(u.placeId ?? u.id, u.place ?? 'No address')
  const sizeName = unsized.find((u) => u.sizeName)?.sizeName ?? mine.find((u) => u.sizeName)?.sizeName ?? 'size'
  const onPlaces = unsized.every((u) => u.placeId)
  const where = onPlaces ? (places.size === 1 ? 'this property' : `these ${places.size} properties`) : unsized.length === 1 ? 'this job' : `these ${unsized.length} jobs`

  return {
    id: p.crew.id,
    name: p.crew.name,
    noun,
    month: { label: now.label, jobs: now.jobs, jobsPerDay: now.jobsPerDay, minutesPerJob: now.minutesPerJob, timeOnJobs: now.timeOnJobs },
    pace,
    arrow,
    why,
    box: line === null ? null : { title: standing && !slow && !moreReturns ? 'Keep doing this' : 'Work on this', lines: [line] },
    chart: chartOf(s.months),
    basis: basisLine(judgedList),
    ownPast: (p.crewCount ?? 3) > 2 ? null : p.crewCount === 2 ? 'Each crew is compared with its own past, not with the other.' : 'This crew is compared with its own past.',
    returns: judged.returns ? `Return visits in ${judged.label}: ${judged.returns} (go-back, warranty and punch-list work orders, and visits marked callback or redo).` : null,
    leftOut: leftOut || null,
    needsSize: unsized.length
      ? { text: `Can’t judge the size yet: add the ${sizeName} to ${where}.`, places: p.addresses ? Array.from(places.entries()).slice(0, 25).map(([id, label]) => ({ id, label })) : [] }
      : null,
  }
}

/** The page's list order, as the sales list ranks: ahead first, then on pace, behind, not yet; then by name. */
export function rankCrews(cards: readonly CrewCard[]): CrewCard[] {
  const rank = (c: CrewCard) => (c.pace.standing ? ['ahead', 'on', 'behind'].indexOf(c.pace.standing) : 3)
  return [...cards].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
}

// ── Sizes: the words come from the service ─────────────────────────────────────────────────────────────────────────

/** The unit a size question / custom field / line is in, and what to multiply by. null = not a size. */
export function sizeUnitOf(text: string): { unit: SizeUnit; times: number } | null {
  const t = text.toLowerCase().replace(/_/g, ' ')
  if (/\bacres?\b/.test(t)) return { unit: 'sqft', times: 43_560 }
  if (/sq\.?\s*(ft|feet|foot)\b|sqft|square\s*(feet|foot|footage)/.test(t)) return { unit: 'sqft', times: 1 }
  if (/\bpallets?\b/.test(t)) return { unit: 'pallet', times: 1 }
  if (/linear|lin\.?\s*(ft|feet)|\blf\b/.test(t)) return { unit: 'lf', times: 1 }
  if (/\bsquares?\b/.test(t)) return { unit: 'square', times: 1 }
  if (/cubic\s*yards?|cu\.?\s*yds?\b/.test(t)) return { unit: 'yard', times: 1 }
  return null
}

/** "Lawn size (sq ft)" → noun "lawn", to add "lawn size". No word of its own → null / "size". */
export function sizeWords(label: string): { noun: string | null; sizeName: string } {
  const bare = label
    .replace(/\([^)]*\)/g, ' ')
    .replace(/_/g, ' ')
    .replace(/\b(sq\.?\s*(ft|feet|foot)|sqft|square (feet|foot|footage)|footage|linear (ft|feet)|acres?|acreage|pallets?|squares|size|area|in|of|total)\b/gi, ' ')
    .replace(/[^a-z ]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
  const noun = /^[a-z]+( [a-z]+)?$/.test(bare) && !/s$/.test(bare) ? bare : null
  return { noun, sizeName: noun ? `${noun} size` : 'size' }
}

/** Words that mean the same kind of thing as a size's own word, looked for in the service's name and work type. */
const SIZE_FAMILIES: Array<{ word: string; noun: RegExp; service: RegExp }> = [
  { word: 'lawn', noun: /lawn|yard|turf|grass/, service: /lawn|mow|turf|grass|sod|fertil|aerat|yard/ },
  { word: 'house', noun: /house|home|siding/, service: /house|home|siding|exterior|soft ?wash/ },
  { word: 'roof', noun: /roof/, service: /roof|shingle/ },
  { word: 'driveway', noun: /driveway|concrete|sidewalk/, service: /driveway|concrete|flatwork|sidewalk/ },
]
/** The size's word is a known one for some other kind of work (a house size asked on a mowing plan). */
export const otherWork = (noun: string | null, service: string): boolean =>
  !!noun && SIZE_FAMILIES.some((f) => f.noun.test(noun)) && !fitSize([{ noun, own: false }], service)
/** "lawn" for a mowing service: what to ask for when no size fits. */
export const serviceNoun = (service: string): string | null => SIZE_FAMILIES.find((f) => f.service.test(service.toLowerCase()))?.word ?? null

/**
 * The one size that belongs to this service, or null (missing). A size's word must be named by the service, or be of its kind;
 * two different words that both fit are not guessed between or added. `own` = the size was asked on this very job or plan:
 * a size with no word of its own counts only when it is that and the only one there is. Earlier in the list wins a tie.
 */
export function fitSize<T extends { noun: string | null; own: boolean }>(list: readonly T[], service: string): T | null {
  const text = service.toLowerCase().replace(/_/g, ' ')
  const one = (found: T[]) => (new Set(found.map((c) => c.noun)).size === 1 ? found[0] : null)
  const named = list.filter((c) => c.noun && new RegExp(`\\b${c.noun}`).test(text))
  if (named.length) return one(named)
  const kind = list.filter((c) => c.noun && SIZE_FAMILIES.some((f) => f.noun.test(c.noun!) && f.service.test(text)))
  if (kind.length) return one(kind)
  return list.length === 1 && !list[0].noun && list[0].own ? list[0] : null
}
