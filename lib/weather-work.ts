/**
 * Weather and work (pure, client-safe): the company's warning limits, the National Weather Service gridpoint series turned into
 * company days, and what a day's scheduled work should say. No loader and no writer of its own: work comes from the Week
 * schedule's readers (lib/schedule-load.ts), the forecast from lib/weather-forecast.ts.
 * The rule everywhere: a missing reading is blank, never zero and never "Good".
 */
import { calendarDaySpan } from '@/lib/job-trades'
import { addDaysYmd, weekdayOfYmd } from '@/lib/service-plans'
import { hourInZone, ymdInZone, zonedInstant } from '@/lib/timezone'

export const FORECAST_DAYS = 7

export type LimitKey = 'rain' | 'wind' | 'cold'

export type WeatherLimits = {
  rain: { on: boolean; pct: number; trades: string[] }
  /** `measure`: gusts, or steady wind (spraying). */
  wind: { on: boolean; mph: number; measure: 'gust' | 'wind'; trades: string[] }
  cold: { on: boolean; strongF: number; trades: string[] }
  /** Working hours in the company's zone, [start, end): rain, wind and cold outside them are not warnings. */
  hours: { start: number; end: number }
}

export type LimitTrade = { slug: string; label: string; active?: boolean }

const INDOOR = /interior|drywall|floor|cabinet|counter ?top|plumb|electric|hvac|insulat|carpet|appliance|finishes|house ?clean|janitor/i
/** Work that is clearly done outside. Anything else ("Painting", "Tile", "Install & replacement") is offered but not picked: when unsure, do not warn. */
const OUTDOOR = /roof|gutter|siding|window|exterior|lawn|landscap|hardscape|mow|sod\b|irrigation|tree|snow|tractor|land work|clean.?up|\bwash|soft.?wash|pressure.?wash|power.?wash|spray|fertiliz|weed|site work|grading|excavat|foundation|framing|concrete|masonry|paving|fenc|deck/i
const SPRAYING = /soft.?wash|spray|fertiliz|weed/i
const ROOF = /^roof/i

const words = (t: LimitTrade) => `${t.slug} ${t.label}`
/** Indoor trades never warn: they are not even offered. */
export const outdoorTrades = <T extends LimitTrade>(trades: readonly T[]): T[] => trades.filter((t) => t.active !== false && !INDOOR.test(words(t)))

/**
 * The starting limits. Roofing: rain 50%, gusts 25 mph. Everyone else: rain 60%, wind 15 mph on spraying work only, no cold limit
 * unless they have a roofing trade. Cold: a warning when the day's high stays under 40°F (shingle makers' cold-weather
 * bulletins). The rain and wind numbers are starting guesses the owner can change.
 */
export function defaultLimits(roofingCompany: boolean, trades: readonly LimitTrade[]): WeatherLimits {
  const outdoor = outdoorTrades(trades).filter((t) => OUTDOOR.test(words(t)))
  const all = outdoor.map((t) => t.slug)
  const roofs = outdoor.filter((t) => ROOF.test(t.slug) || ROOF.test(t.label)).map((t) => t.slug)
  const spraying = outdoor.filter((t) => SPRAYING.test(words(t))).map((t) => t.slug)
  return {
    rain: { on: true, pct: roofingCompany ? 50 : 60, trades: all },
    wind: roofingCompany ? { on: true, mph: 25, measure: 'gust', trades: all } : { on: true, mph: 15, measure: 'wind', trades: spraying },
    cold: { on: roofingCompany || roofs.length > 0, strongF: 40, trades: roofs },
    hours: { start: 7, end: 18 },
  }
}

const int = (v: unknown, min: number, max: number): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null)
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/** What is stored (`orgs.settings.scheduling.weather`) over the starting limits; nonsense falls back, unknown / indoor trades drop. */
export function readLimits(stored: unknown, roofingCompany: boolean, trades: readonly LimitTrade[]): WeatherLimits {
  const d = defaultLimits(roofingCompany, trades)
  const s = obj(stored)
  const allowed = new Set(outdoorTrades(trades).map((t) => t.slug))
  const list = (v: unknown, fallback: string[]) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && allowed.has(x)) : fallback)
  const on = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback)
  const rain = obj(s.rain)
  const wind = obj(s.wind)
  const cold = obj(s.cold)
  const hours = obj(s.hours)
  const start = int(hours.start, 0, 23)
  const end = int(hours.end, 1, 24)
  return {
    rain: { on: on(rain.on, d.rain.on), pct: int(rain.pct, 1, 100) ?? d.rain.pct, trades: list(rain.trades, d.rain.trades) },
    wind: { on: on(wind.on, d.wind.on), mph: int(wind.mph, 1, 150) ?? d.wind.mph, measure: wind.measure === 'gust' || wind.measure === 'wind' ? wind.measure : d.wind.measure, trades: list(wind.trades, d.wind.trades) },
    cold: { on: on(cold.on, d.cold.on), strongF: int(cold.strongF, -20, 100) ?? d.cold.strongF, trades: list(cold.trades, d.cold.trades) },
    hours: start !== null && end !== null && start < end ? { start, end } : d.hours,
  }
}

/** A save from the settings card: every value checked, nothing silently replaced. */
export function parseLimits(body: unknown, trades: readonly LimitTrade[]): { ok: true; limits: WeatherLimits } | { ok: false; error: string } {
  const b = obj(body)
  const rain = obj(b.rain)
  const wind = obj(b.wind)
  const cold = obj(b.cold)
  const hours = obj(b.hours)
  const allowed = new Set(outdoorTrades(trades).map((t) => t.slug))
  const fail = (error: string) => ({ ok: false as const, error })
  for (const r of [rain, wind, cold]) {
    if (typeof r.on !== 'boolean') return fail('Turn each warning on or off')
    if (!Array.isArray(r.trades) || !r.trades.every((x) => typeof x === 'string' && allowed.has(x))) return fail('Pick from your outdoor work types')
  }
  const pct = int(rain.pct, 1, 100)
  if (pct === null) return fail('Rain chance must be a whole number from 1 to 100')
  const mph = int(wind.mph, 1, 150)
  if (mph === null) return fail('Wind must be a whole number from 1 to 150 mph')
  if (wind.measure !== 'gust' && wind.measure !== 'wind') return fail('Pick gusts or steady wind')
  const strongF = int(cold.strongF, -20, 100)
  if (strongF === null) return fail('Temperatures must be whole numbers from -20 to 100')
  const start = int(hours.start, 0, 23)
  const end = int(hours.end, 1, 24)
  if (start === null || end === null || start >= end) return fail('Working hours must end after they start')
  const uniq = (v: unknown) => Array.from(new Set(v as string[]))
  return {
    ok: true,
    limits: {
      rain: { on: rain.on as boolean, pct, trades: uniq(rain.trades) },
      wind: { on: wind.on as boolean, mph, measure: wind.measure, trades: uniq(wind.trades) },
      cold: { on: cold.on as boolean, strongF, trades: uniq(cold.trades) },
      hours: { start, end },
    },
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The forecast: NWS gridpoint series → company days
// ---------------------------------------------------------------------------------------------------------------------

/** One gridpoint series as NWS sends it: `validTime` is "<instant>/<ISO 8601 duration>". */
export type GridSeries = { uom?: string; values?: Array<{ validTime?: string; value?: unknown }> } | null | undefined
export type GridProperties = Partial<Record<'temperature' | 'maxTemperature' | 'minTemperature' | 'probabilityOfPrecipitation' | 'windSpeed' | 'windGust' | 'skyCover' | 'weather', GridSeries>>

/** A working-hours reading; `full` = every hour asked for had a value (only then may a day be called Good). */
export type Reading = { v: number | null; full: boolean }
export type SkyIcon = 'sun' | 'partly' | 'cloud' | 'rain' | 'storm' | 'snow' | 'fog'
export type DayForecast = { day: string; high: number | null; low: number | null; icon: SkyIcon | null; rain: Reading; wind: Reading; gust: Reading }

type Span = { from: number; to: number; value: unknown }

function spans(series: GridSeries): Span[] {
  const out: Span[] = []
  for (const row of series?.values ?? []) {
    const [at, duration] = String(row.validTime ?? '').split('/')
    const from = Date.parse(at)
    const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(duration ?? '')
    if (!Number.isFinite(from) || !m) continue
    const ms = (Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 3_600_000 + Number(m[3] ?? 0) * 60_000
    if (ms > 0) out.push({ from, to: from + ms, value: row.value })
  }
  return out
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** Whole °F / mph / % from the series' own unit; an unknown unit is blank, never guessed. */
function converter(series: GridSeries, kind: 'temp' | 'speed' | 'pct'): (v: unknown) => number | null {
  const uom = String(series?.uom ?? '')
  const f =
    kind === 'pct' ? (n: number) => n
    : kind === 'temp' ? (uom.endsWith('degC') ? (n: number) => (n * 9) / 5 + 32 : uom.endsWith('degF') ? (n: number) => n : null)
    : uom.endsWith('km_h-1') ? (n: number) => n * 0.621371 : uom.endsWith('m_s-1') ? (n: number) => n * 2.236936 : null
  return (v) => {
    const n = num(v)
    return n === null || !f ? null : Math.round(f(n))
  }
}

function sample(series: GridSeries, kind: 'temp' | 'speed' | 'pct', at: readonly number[]): Reading {
  const list = spans(series)
  const conv = converter(series, kind)
  const got = at.map((t) => conv(list.find((s) => t >= s.from && t < s.to)?.value)).filter((v): v is number => v !== null)
  return { v: got.length ? Math.max(...got) : null, full: at.length > 0 && got.length === at.length }
}

function skyIcon(grid: GridProperties, at: readonly number[], rain: number | null): SkyIcon | null {
  const kinds = new Set<string>()
  for (const s of spans(grid.weather)) {
    if (!at.some((t) => t >= s.from && t < s.to)) continue
    for (const w of Array.isArray(s.value) ? (s.value as Array<{ weather?: string | null }>) : []) if (w?.weather) kinds.add(w.weather)
  }
  const has = (re: RegExp) => Array.from(kinds).some((k) => re.test(k))
  const wet = rain !== null && rain >= 40
  if (wet && has(/thunder/)) return 'storm'
  if (wet && has(/snow|sleet|ice|freezing/)) return 'snow'
  if (wet) return 'rain'
  if (has(/fog/)) return 'fog'
  const sky = spans(grid.skyCover)
  const cover = at.map((t) => num(sky.find((s) => t >= s.from && t < s.to)?.value)).filter((v): v is number => v !== null)
  if (!cover.length) return null
  const avg = cover.reduce((a, b) => a + b, 0) / cover.length
  return avg >= 70 ? 'cloud' : avg >= 35 ? 'partly' : 'sun'
}

/**
 * Today and the six days after it, in the company's zone (days are calendar days, so a clock change never shifts one). Rain, wind
 * are read over the working hours only; today starts at the current hour. High = the feed's own daytime maximum for that day (the
 * ONE high: the row shows it and the cold rule reads it, so it stays right after the morning's hours drop off), low = the minimum
 * that ends that morning.
 */
export function forecastDays(grid: GridProperties, now: Date, timeZone: string, hours: WeatherLimits['hours']): DayForecast[] {
  const today = ymdInZone(now, timeZone)
  const daily = (series: GridSeries, day: string, edge: 'start' | 'end') => {
    const conv = converter(series, 'temp')
    const hit = spans(series).find((s) => ymdInZone(new Date(edge === 'start' ? s.from : s.to - 1), timeZone) === day)
    return hit ? conv(hit.value) : null
  }
  return Array.from({ length: FORECAST_DAYS }, (_, i) => {
    const day = addDaysYmd(today, i)
    const first = i === 0 ? Math.max(hours.start, hourInZone(now, timeZone)) : hours.start
    const at = Array.from({ length: Math.max(0, hours.end - first) }, (_, h) => zonedInstant(day, `${String(first + h).padStart(2, '0')}:00`, timeZone).getTime())
    const rain = sample(grid.probabilityOfPrecipitation, 'pct', at)
    return {
      day,
      high: daily(grid.maxTemperature, day, 'start'),
      low: daily(grid.minTemperature, day, 'end'),
      icon: skyIcon(grid, at, rain.v),
      rain,
      wind: sample(grid.windSpeed, 'speed', at),
      gust: sample(grid.windGust, 'speed', at),
    }
  })
}

// ---------------------------------------------------------------------------------------------------------------------
// Work against the forecast
// ---------------------------------------------------------------------------------------------------------------------

/** One booked piece of work on one day. `ref` is the schedule card's key (`wo:<id>` / `visit:<id>`): what gets highlighted. */
export type DayWork = { day: string; ref: string; /** Trade bookings of one job count once. */ job: string; trade: string; done: boolean }

type TradeRow = { id: string; job_id: string; trade: string; status: string; scheduled_date: string; install_days: number; job_status?: string }
type VisitRow = { id: string; status: string; scheduledDate: string; trade?: string | null }

/**
 * The Week schedule's own rows, one entry per day each is on (a 2-day crew is on both). The undated "Not assigned" queue is not
 * passed in; cancelled, skipped and on-hold work is left out; finished work is counted but never warned about. The ONE rule for how
 * much is booked on a day: the weather strip and Today's "Next:" line (lib/today-crews.ts) both count with it.
 */
export function workByDay(days: readonly string[], scheduled: readonly TradeRow[], visits: readonly VisitRow[]): DayWork[] {
  const out: DayWork[] = []
  const on = new Set(days)
  for (const t of scheduled) {
    if (t.status === 'cancelled' || t.status === 'on_hold' || t.job_status === 'on_hold') continue
    for (let i = 0; i < calendarDaySpan(t.install_days); i++) {
      const day = addDaysYmd(t.scheduled_date, i)
      if (on.has(day)) out.push({ day, ref: `wo:${t.id}`, job: t.job_id, trade: t.trade, done: t.status === 'completed' })
    }
  }
  for (const v of visits) {
    if (v.status === 'cancelled' || v.status === 'skipped' || !on.has(v.scheduledDate)) continue
    out.push({ day: v.scheduledDate, ref: `visit:${v.id}`, job: `visit:${v.id}`, trade: v.trade ?? '', done: v.status === 'completed' })
  }
  return out
}

export type Warning = { day: string; key: LimitKey; strong: boolean; /** "70% rain", "Cold, high 36°" */ short: string; /** In the day's row or header: "70% rain", "Cold" */ pill: string; count: number; /** "2 roofs Thursday, 70% rain" */ line: string; refs: string[] }
export type DayOutlook = { day: string; forecast: DayForecast | null; /** Jobs and visits booked; null = the schedule could not be read. */ jobs: number | null; /** How many of `jobs` are visits. */ visits?: number; status: 'good' | 'open' | 'warn' | 'unknown'; warnings: Warning[]; /** A day with nothing booked whose weather is over one of the company's limits: not a day to move work to. */ over?: { word: 'Rain' | 'Wind' | 'Cold'; short: string } }

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const

/** Jobs (once each, however many crews) and visits booked on a day. */
export function bookedOn(work: readonly DayWork[], day: string): { jobs: number; visits: number } {
  const keys = new Set(work.filter((w) => w.day === day).map((w) => w.job))
  const visits = Array.from(keys).filter((k) => k.startsWith('visit:')).length
  return { jobs: keys.size - visits, visits }
}

function noun(trades: ReadonlySet<string>, count: number, label: (slug: string) => string): string {
  const s = count === 1 ? '' : 's'
  if (trades.size !== 1) return `job${s}`
  const slug = Array.from(trades)[0]
  return slug === 'roofing' ? `roof${s}` : `${label(slug).toLowerCase()} job${s}` // roofing-ok: only for a company whose work is the roofing trade
}

const RULES: ReadonlyArray<{ key: LimitKey; read: (f: DayForecast, l: WeatherLimits) => Reading; hit: (v: number, l: WeatherLimits) => boolean; short: (v: number, l: WeatherLimits) => string; /** The words beside the row's temperatures, when shorter. */ pill?: string }> = [
  { key: 'rain', read: (f) => f.rain, hit: (v, l) => v >= l.rain.pct, short: (v) => `${v}% rain` },
  { key: 'wind', read: (f, l) => (l.wind.measure === 'gust' ? f.gust : f.wind), hit: (v, l) => v >= l.wind.mph, short: (v, l) => `${v} mph ${l.wind.measure === 'gust' ? 'gusts' : 'wind'}` },
  // The day's HIGH, not its coldest hour: winter mornings are under 40 all season (Nathan, 2026-12-24). Beside the row's temperatures
  // the pill just says "Cold"; the top line and the ringed card say the number.
  { key: 'cold', read: (f) => ({ v: f.high, full: f.high !== null }), hit: (v, l) => v < l.cold.strongF, short: (v) => `Cold, high ${v}°`, pill: 'Cold' },
]

/** The worst limit a day's weather is over, whoever is booked (cold first, as on a booked day). A limit that covers no work says nothing. */
function overLimit(forecast: DayForecast | null, limits: WeatherLimits): DayOutlook['over'] {
  if (!forecast) return undefined
  for (const key of ['cold', 'rain', 'wind'] as const) {
    const rule = RULES.find((r) => r.key === key)!
    const reading = rule.read(forecast, limits)
    if (limits[key].on && limits[key].trades.length && reading.v !== null && rule.hit(reading.v, limits)) return { word: WORD[key], short: rule.short(reading.v, limits) }
  }
  return undefined
}

const WORD = { rain: 'Rain', wind: 'Wind', cold: 'Cold' } as const

/** What one day says. `work` null = the schedule could not be read (no counts, no "Good", no "Open day"). */
export function dayOutlook(day: string, today: string, forecast: DayForecast | null, work: readonly DayWork[] | null, limits: WeatherLimits, label: (slug: string) => string): DayOutlook {
  if (!work) return { day, forecast, jobs: null, status: 'unknown', warnings: [] }
  const mine = work.filter((w) => w.day === day)
  const booked = bookedOn(mine, day)
  const jobs = booked.jobs + booked.visits
  if (!mine.length) return { day, forecast, jobs: 0, status: 'open', warnings: [], over: overLimit(forecast, limits) }
  const warnings: Warning[] = []
  let complete = true
  for (const rule of RULES) {
    const limit = limits[rule.key]
    const affected = limit.on ? mine.filter((w) => !w.done && limit.trades.includes(w.trade)) : []
    if (!affected.length) continue
    const reading = forecast ? rule.read(forecast, limits) : { v: null, full: false }
    if (reading.v !== null && rule.hit(reading.v, limits)) {
      const count = new Set(affected.map((w) => w.job)).size
      const short = rule.short(reading.v, limits)
      const when = day === today ? 'today' : WEEKDAYS[weekdayOfYmd(day)]
      warnings.push({ day, key: rule.key, strong: rule.key === 'cold', short, pill: rule.pill ?? short, count, line: `${count} ${noun(new Set(affected.map((w) => w.trade)), count, label)} ${when}, ${short.replace(/^Cold/, 'cold')}`, refs: affected.map((w) => w.ref) })
    } else if (!reading.full) complete = false
  }
  // The worst first (a strong one, else rain before wind): it is the one named on the line, the column and the header pill.
  warnings.sort((a, b) => Number(b.strong) - Number(a.strong))
  // A missing forecast day is blank even for work no rule covers.
  return { day, forecast, jobs, ...(booked.visits ? { visits: booked.visits } : {}), status: warnings.length ? 'warn' : forecast && complete ? 'good' : 'unknown', warnings }
}

/** The one line on top: the soonest warned day's worst problem, and how many more problems there are. */
export function topWarning(days: readonly DayOutlook[]): { warning: Warning; more: number; outlook: DayOutlook } | null {
  const warned = [...days].filter((d) => d.warnings.length).sort((a, b) => a.day.localeCompare(b.day))
  if (!warned.length) return null
  return { warning: warned[0].warnings[0], more: warned.reduce((n, d) => n + d.warnings.length, 0) - 1, outlook: warned[0] }
}

/** Cards named in one link; a very busy day rings the first ones (the address stays a sane length). */
export const MAX_SPOTS = 25

/** A day's tap: that day on the schedule, ringing every job any of its warnings is about, labelled with the worst. */
export function dayHref(o: Pick<DayOutlook, 'day' | 'warnings'>): string {
  const refs = Array.from(new Set(o.warnings.flatMap((w) => w.refs))).map((r) => `${r}@${o.day}`)
  return scheduleDayHref(o.day, o.warnings.length ? { refs, short: o.warnings[0].short } : null)
}

/** That day on the Week schedule; a warning also rings its cards (components/needs-you/FixSpotlight.tsx, `fix=spot`). */
export function scheduleDayHref(day: string, warning?: Pick<Warning, 'refs' | 'short'> | null): string {
  const q = new URLSearchParams({ view: 'week', day })
  if (warning) {
    q.set('fix', 'spot')
    q.set('at', warning.refs.slice(0, MAX_SPOTS).join(' '))
    q.set('why', warning.short)
  }
  return `/ops/schedule?${q.toString()}`
}

/**
 * The Week schedule's days against the forecast, from the rows the board already loaded. Days outside the forecast are absent.
 * Some visits unread: what did load still warns (nothing here ever says "Good").
 */
export function weekWeather(
  input: { days: readonly DayForecast[]; today: string; limits: WeatherLimits; trades: readonly LimitTrade[] } | null,
  rows: { scheduled: readonly TradeRow[]; visits: readonly VisitRow[] } | null,
  days: readonly string[],
): Map<string, DayOutlook> {
  const out = new Map<string, DayOutlook>()
  if (!input) return out
  const work = rows ? workByDay(days, rows.scheduled, rows.visits) : null
  const label = (slug: string) => input.trades.find((t) => t.slug === slug)?.label ?? 'Other'
  for (const day of days) {
    const forecast = input.days.find((d) => d.day === day)
    if (forecast) out.set(day, dayOutlook(day, input.today, forecast, work, input.limits, label))
  }
  return out
}
