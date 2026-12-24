import { MAX_SPOTS, dayHref, dayOutlook, defaultLimits, forecastDays, parseLimits, readLimits, scheduleDayHref, topWarning, weekWeather, workByDay, type DayForecast, type GridProperties, type LimitTrade } from '@/lib/weather-work'
import { DEFAULT_ORG_TRADES } from '@/lib/org-trades'
import { INDUSTRY_PROFILES } from '@/lib/industry-profiles'

const ZONE = 'America/New_York'
const ROOFING: LimitTrade[] = DEFAULT_ORG_TRADES.map((t) => ({ slug: t.slug, label: t.label }))
const label = (slug: string) => ROOFING.find((t) => t.slug === slug)?.label ?? slug
const roofLimits = defaultLimits(true, ROOFING)

const series = (uom: string, rows: Array<[string, unknown]>) => ({ uom, values: rows.map(([validTime, value]) => ({ validTime, value })) })
/** One value across ten days, so every working hour has a reading. */
const flat = (uom: string, value: unknown, from = '2026-03-01T00:00:00+00:00') => series(uom, [[`${from}/P40D`, value]])
const grid = (over: Partial<GridProperties> = {}, from?: string): GridProperties => ({
  temperature: flat('wmoUnit:degC', 21, from),
  probabilityOfPrecipitation: flat('wmoUnit:percent', 10, from),
  windSpeed: flat('wmoUnit:km_h-1', 8, from),
  windGust: flat('wmoUnit:km_h-1', 16, from),
  skyCover: flat('wmoUnit:percent', 10, from),
  ...over,
})
const trade = (id: string, day: string, over: Partial<{ trade: string; job_id: string; status: string; install_days: number }> = {}) => ({ id, job_id: `job-${id}`, trade: 'roofing', status: 'scheduled', scheduled_date: day, install_days: 1, ...over })

describe('limits', () => {
  it('roofing starting numbers; indoor and "other" trades are not picked', () => {
    expect(roofLimits.rain).toEqual({ on: true, pct: 50, trades: ['roofing', 'gutters', 'siding', 'windows'] })
    expect(roofLimits.wind).toMatchObject({ mph: 25, measure: 'gust' })
    expect(roofLimits.cold).toMatchObject({ on: true, strongF: 40, trades: ['roofing'] })
  })

  // Every trade label of every profile, by hand: true = warns by default. When unsure it is false.
  const EXPECTED: Record<string, Record<string, boolean>> = {
    roofing: { Roofing: true, Gutters: true, Siding: true, Windows: true, Other: false },
    lawn_landscape: { 'Lawn care': true, Landscaping: true, 'Tractor / land work': true, 'Clean-up': true, 'Soft wash / pressure washing': true },
    exterior_cleaning: { 'Pressure washing': true, 'Soft wash': true, 'Window cleaning': true, 'Gutter cleaning': true },
    home_builder: { 'Site work': true, Foundation: true, Framing: true, Roofing: true, Plumbing: false, Electrical: false, HVAC: false, Finishes: false },
    service_trades: { Plumbing: false, HVAC: false, Electrical: false, 'Drain & sewer': false, 'Install & replacement': false },
  }

  it.each(Object.values(INDUSTRY_PROFILES).map((p) => [p.id, p] as const))('%s: which trades warn by default', (id, profile) => {
    const trades = (profile.trades ?? DEFAULT_ORG_TRADES).map((t) => ({ slug: t.label.toLowerCase().replace(/[^a-z]+/g, '_'), label: t.label }))
    expect(trades.map((t) => t.label).sort()).toEqual(Object.keys(EXPECTED[id]).sort())
    const limits = defaultLimits(id === 'roofing', trades)
    expect(Object.fromEntries(trades.map((t) => [t.label, limits.rain.trades.includes(t.slug)]))).toEqual(EXPECTED[id])
    for (const slug of [...limits.wind.trades, ...limits.cold.trades]) expect(limits.rain.trades).toContain(slug)
  })

  it('a company’s own unclear trades do not warn; a clearly outdoor one does', () => {
    const t = (label: string) => ({ slug: label.toLowerCase().replace(/[^a-z]+/g, '_'), label })
    const warns = (label: string) => defaultLimits(false, [t(label)]).rain.trades.length === 1
    for (const label of ['Tile', 'Painting', 'Trim', 'Carpentry', 'Repairs', 'Install & replacement']) expect([label, warns(label)]).toEqual([label, false])
    for (const label of ['Exterior painting', 'Tile roofing', 'Fencing', 'Concrete', 'Mowing', 'Snow removal']) expect([label, warns(label)]).toEqual([label, true])
  })

  it('lawn and washing starting numbers', () => {
    const lawn = [{ slug: 'lawn_care', label: 'Lawn care' }, { slug: 'soft_wash', label: 'Soft wash / pressure washing' }]
    expect(defaultLimits(false, lawn)).toMatchObject({ rain: { pct: 60, trades: ['lawn_care', 'soft_wash'] }, wind: { mph: 15, measure: 'wind', trades: ['soft_wash'] }, cold: { on: false, trades: [] } })
    // "roof wash" is not a roofing trade.
    expect(defaultLimits(false, [{ slug: 'soft_wash', label: 'Soft wash (roof wash)' }]).cold.on).toBe(false)
  })

  it('a stored value wins; nonsense and unknown trades fall away', () => {
    const l = readLimits({ rain: { on: false, pct: 0, trades: ['roofing', 'ghost'] }, hours: { start: 18, end: 7 } }, true, ROOFING)
    expect(l.rain).toEqual({ on: false, pct: 50, trades: ['roofing'] })
    expect(l.hours).toEqual({ start: 7, end: 18 })
  })

  it('a save is checked, never silently replaced', () => {
    const good = defaultLimits(true, ROOFING)
    expect(parseLimits(good, ROOFING).ok).toBe(true)
    for (const bad of [
      { ...good, rain: { ...good.rain, pct: null } },
      { ...good, rain: { ...good.rain, pct: 101 } },
      { ...good, wind: { ...good.wind, trades: ['ghost'] } },
      { ...good, cold: { ...good.cold, strongF: 101 } },
      { ...good, hours: { start: 9, end: 9 } },
      null,
    ]) expect(parseLimits(bad, ROOFING).ok).toBe(false)
    // A value saved for the retired "Cool" note is ignored, whatever it was, and not saved again.
    const old = parseLimits({ ...good, cold: { ...good.cold, warnF: 30 } }, ROOFING)
    expect(old.ok && old.limits.cold).toEqual(good.cold)
  })
})

describe('forecast days', () => {
  it.each([
    ['March clock change', '2026-03-07T17:00:00Z', ['2026-03-07', '2026-03-08', '2026-03-09', '2026-03-10', '2026-03-11', '2026-03-12', '2026-03-13'], '2026-03-01T00:00:00+00:00'],
    ['November clock change', '2026-10-31T16:00:00Z', ['2026-10-31', '2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'], '2026-10-20T00:00:00+00:00'],
  ])('%s: seven company days, none skipped or doubled', (_n, now, days, from) => {
    const out = forecastDays(grid({}, from), new Date(now), ZONE, roofLimits.hours)
    expect(out.map((d) => d.day)).toEqual(days)
    expect(out.every((d) => d.rain.full && d.rain.v === 10)).toBe(true)
  })

  it('working hours follow the company clock on both sides of a clock change', () => {
    // 7:00 company time is 12:00Z before 8 March 2026 and 11:00Z from it. Rain for one hour at 11:00Z each day.
    const rain = series('wmoUnit:percent', [['2026-03-07T11:00:00+00:00/PT1H', 90], ['2026-03-07T12:00:00+00:00/PT12H', 0], ['2026-03-09T11:00:00+00:00/PT1H', 90], ['2026-03-09T12:00:00+00:00/PT12H', 0]])
    const out = forecastDays(grid({ probabilityOfPrecipitation: rain }), new Date('2026-03-07T05:00:00Z'), ZONE, roofLimits.hours)
    expect(out[0].rain.v).toBe(0)
    expect(out[2].rain.v).toBe(90)
  })

  it('a night shower is not a reading; units convert; a null stays blank and not full', () => {
    const rain = series('wmoUnit:percent', [['2026-03-10T07:00:00+00:00/PT2H', 100], ['2026-03-10T11:00:00+00:00/PT12H', null]])
    const day = forecastDays(grid({ probabilityOfPrecipitation: rain, windGust: flat('wmoUnit:km_h-1', 48.28) }), new Date('2026-03-10T05:00:00Z'), ZONE, roofLimits.hours)[0]
    expect(day.rain).toEqual({ v: null, full: false })
    expect(day.gust.v).toBe(30)
    expect(forecastDays(grid({ windGust: flat('unknown', 50) }), new Date('2026-03-10T05:00:00Z'), ZONE, roofLimits.hours)[0].gust.v).toBeNull()
  })

  it('daytime high and that morning’s low; a missing one is blank', () => {
    const g = grid({ maxTemperature: series('wmoUnit:degC', [['2026-03-10T11:00:00+00:00/PT13H', 12]]), minTemperature: series('wmoUnit:degC', [['2026-03-10T00:00:00+00:00/PT14H', 3]]) })
    const out = forecastDays(g, new Date('2026-03-10T05:00:00Z'), ZONE, roofLimits.hours)
    expect([out[0].high, out[0].low, out[1].high, out[1].low]).toEqual([54, 37, null, null])
  })

  it('after working hours today has no reading', () => {
    const out = forecastDays(grid(), new Date('2026-03-10T23:30:00Z'), ZONE, roofLimits.hours)
    expect(out[0].rain).toEqual({ v: null, full: false })
  })
})

describe('work against the forecast', () => {
  const day = '2026-03-12'
  const wet: DayForecast = { ...forecastDays(grid({ probabilityOfPrecipitation: flat('wmoUnit:percent', 70) }), new Date('2026-03-10T12:00:00Z'), ZONE, roofLimits.hours)[2], high: 70 }
  const dry: DayForecast = { ...forecastDays(grid(), new Date('2026-03-10T12:00:00Z'), ZONE, roofLimits.hours)[2], high: 70 }
  const run = (f: typeof wet | null, rows: ReturnType<typeof trade>[] | null) => dayOutlook(day, '2026-03-10', f, rows ? workByDay([day], rows, []) : null, roofLimits, label)

  it('"2 roofs Thursday, 70% rain", two crews on one job counting once', () => {
    const o = run(wet, [trade('a', day), trade('b', day), trade('c', day, { job_id: 'job-b' })])
    expect(o.warnings[0].line).toBe('2 roofs Thursday, 70% rain')
    expect(o.warnings[0].refs).toEqual(['wo:a', 'wo:b', 'wo:c'])
    expect(o.jobs).toBe(2)
    expect(topWarning([o])?.warning.short).toBe('70% rain')
  })

  it('good, open, blank: never good on a missing reading', () => {
    expect(run(dry, [trade('a', day)]).status).toBe('good')
    expect(run(dry, []).status).toBe('open')
    expect(run({ ...dry, high: null }, [trade('a', day)]).status).toBe('unknown')
    expect(run(null, [trade('a', day)]).status).toBe('unknown')
    expect(run({ ...dry, gust: { v: null, full: false } }, [trade('a', day)]).status).toBe('unknown')
    expect(run(dry, null)).toMatchObject({ status: 'unknown', jobs: null })
    // Work no rule covers is good in any weather; finished work never warns.
    expect(run(wet, [trade('a', day, { trade: 'other' })]).status).toBe('good')
    expect(run(wet, [trade('a', day, { status: 'completed' })]).warnings).toEqual([])
  })

  it('cold reads the day’s one high: a warning under 40, nothing from 40 up or without a high', () => {
    const at = (high: number | null) => run({ ...dry, high }, [trade('a', day)])
    expect(at(39)).toMatchObject({ status: 'warn', warnings: [{ strong: true, pill: 'Cold', short: 'Cold, high 39°', line: '1 roof Thursday, cold, high 39°' }] })
    expect(at(40)).toMatchObject({ status: 'good', warnings: [] })
    expect(at(null)).toMatchObject({ status: 'unknown', warnings: [] })
  })

  it('a real Concord winter week (NWS GSP/128,74): only Sunday’s rain warns', () => {
    // Fri 25 Dec to Thu 31: low and high °F. Every morning is under 40, which must not warn.
    const temps = [[28, 44], [23, 50], [31, 50], [30, 53], [28, 52], [25, 50], [24, 50]]
    const c = (f: number) => ((f - 32) * 5) / 9
    const rows: Array<[string, unknown]> = []
    temps.forEach(([lo, hi], i) => {
      // Company midnight is 05:00Z. The live feed's mixed durations: a cold night, a one-hour step, the warm middle, the rest.
      const d = `2026-12-${25 + i}`
      rows.push([`${d}T05:00:00+00:00/PT6H`, c(lo)], [`${d}T11:00:00+00:00/PT2H`, c(lo)], [`${d}T13:00:00+00:00/PT6H`, c(hi - 4)], [`${d}T19:00:00+00:00/PT1H`, c(hi)], [`${d}T20:00:00+00:00/PT6H`, c(hi - 6)])
    })
    const week = forecastDays(
      grid({
        temperature: series('wmoUnit:degC', rows),
        maxTemperature: series('wmoUnit:degC', temps.map(([, hi], i): [string, unknown] => [`2026-12-${25 + i}T12:00:00+00:00/PT13H`, c(hi)])),
        probabilityOfPrecipitation: series('wmoUnit:percent', [['2026-12-25T05:00:00+00:00/P1D', 0], ['2026-12-26T05:00:00+00:00/P1D', 5], ['2026-12-27T05:00:00+00:00/P1D', 68], ['2026-12-28T05:00:00+00:00/P4D', 0]]),
        windSpeed: flat('wmoUnit:km_h-1', 8, '2026-12-20T00:00:00+00:00'),
        windGust: flat('wmoUnit:km_h-1', 16, '2026-12-20T00:00:00+00:00'),
        skyCover: flat('wmoUnit:percent', 10, '2026-12-20T00:00:00+00:00'),
      }),
      new Date('2026-12-25T10:00:00Z'), ZONE, roofLimits.hours,
    )
    expect(week.map((d) => d.high)).toEqual(temps.map(([, hi]) => hi))
    const booked = [trade('a', '2026-12-25'), trade('b', '2026-12-27'), trade('c', '2026-12-28'), trade('d', '2026-12-30')]
    const work = workByDay(week.map((d) => d.day), booked, [])
    const out = week.map((d) => dayOutlook(d.day, '2026-12-25', d, work, roofLimits, label))
    expect(out.map((o) => o.status)).toEqual(['good', 'open', 'warn', 'good', 'open', 'good', 'open'])
    expect(topWarning(out)?.warning.line).toBe('1 roof Sunday, 68% rain')
  })

  it('late in the day, with the morning’s hours gone from the feed, today keeps its high and does not turn "Cold"', () => {
    const g = grid({
      temperature: series('wmoUnit:degC', [['2026-03-10T20:00:00+00:00/PT12H', 3]]), // 37°F is all that is left
      maxTemperature: series('wmoUnit:degC', [['2026-03-10T11:00:00+00:00/PT13H', 8]]), // the day reached 46°F
    })
    const out = forecastDays(g, new Date('2026-03-10T20:30:00Z'), ZONE, roofLimits.hours)[0]
    expect(out.high).toBe(46)
    const o = dayOutlook('2026-03-10', '2026-03-10', out, workByDay(['2026-03-10'], [trade('a', '2026-03-10')], []), roofLimits, label)
    expect(o.warnings).toEqual([])
  })

  it('a day with nothing booked but over a limit is not "open": it says which, cold first, and only for limits that cover work', () => {
    expect(run(dry, []).over).toBeUndefined()
    expect(run(wet, [])).toMatchObject({ status: 'open', jobs: 0, warnings: [], over: { word: 'Rain', short: '70% rain' } })
    expect(run({ ...wet, high: 36 }, []).over).toEqual({ word: 'Cold', short: 'Cold, high 36°' })
    expect(run({ ...dry, gust: { v: 31, full: true } }, []).over).toEqual({ word: 'Wind', short: '31 mph gusts' })
    expect(topWarning([run(wet, [])])).toBeNull()
    const none = { ...roofLimits, rain: { ...roofLimits.rain, on: false }, cold: { ...roofLimits.cold, trades: [] } }
    expect(dayOutlook(day, '2026-03-10', { ...wet, high: 20 }, [], none, label).over).toBeUndefined()
  })

  it('the line names the soonest day’s worst problem and counts the rest; the tap rings all of them', () => {
    const bad = run({ ...wet, high: 36, gust: { v: 31, full: true } }, [trade('a', day), trade('g', day, { trade: 'gutters' })])
    expect(bad.warnings.map((w) => w.key)).toEqual(['cold', 'rain', 'wind'])
    const later = { ...run(wet, [trade('a', day)]), day: '2026-03-13' }
    const top = topWarning([later, bad])!
    expect([top.outlook.day, top.warning.short, top.more]).toEqual([day, 'Cold, high 36°', 3])
    expect(new URL(dayHref(bad), 'http://x.test').searchParams.get('at')).toBe(`wo:a@${day} wo:g@${day}`)
  })

  it('a very busy day keeps the link short', () => {
    const refs = Array.from({ length: 200 }, (_, i) => `wo:${i}@${day}`)
    const at = new URL(scheduleDayHref(day, { refs, short: '70% rain' }), 'http://x.test').searchParams.get('at')!
    expect(at.split(' ')).toHaveLength(MAX_SPOTS)
  })

  it('cancelled and skipped work is left out; a two-day crew is on both days', () => {
    const rows = workByDay(['2026-03-12', '2026-03-13'], [trade('a', '2026-03-12', { install_days: 2 }), trade('x', day, { status: 'cancelled' })], [{ id: 'v', status: 'skipped', scheduledDate: day }])
    expect(rows.map((r) => `${r.ref}@${r.day}`)).toEqual(['wo:a@2026-03-12', 'wo:a@2026-03-13'])
  })

  it('a lawn company never reads roofing words', () => {
    const lawn = [{ slug: 'lawn_care', label: 'Lawn care' }]
    const o = dayOutlook(day, '2026-03-10', wet, workByDay([day], [trade('a', day, { trade: 'lawn_care' })], []), defaultLimits(false, lawn), () => 'Lawn care')
    expect(o.warnings[0].line).toBe('1 lawn care job Thursday, 70% rain')
  })

  it('the Week header map only holds forecast days, and the link carries the cards', () => {
    const map = weekWeather({ days: [wet], today: '2026-03-10', limits: roofLimits, trades: ROOFING }, { scheduled: [trade('a', day)], visits: [] }, ['2026-03-09', day])
    expect(Array.from(map.keys())).toEqual([day])
    expect(scheduleDayHref(day, { refs: ['wo:a@2026-03-12'], short: '70% rain' })).toBe('/ops/schedule?view=week&day=2026-03-12&fix=spot&at=wo%3Aa%402026-03-12&why=70%25+rain')
  })
})
