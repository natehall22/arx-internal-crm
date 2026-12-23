/**
 * The Gopher's area watcher: "work is concentrating in one area" (owner Nathan, 2026-12-23). PURE: the company's work in, findings and,
 * when there are none, the reason out. No database, no clock, no AI: every number is counted here. Numbers: lib/gopher/settings.ts.
 *
 * The rules (each pinned in lib/__tests__/gopher-area.test.ts):
 *  - HOMES, not visits: a yard mowed four times is one home, and one customer with several homes in the area counts once.
 *  - A builder's lots are left out: 20 lots for one builder are not 20 homeowners.
 *  - EQUAL LENGTHS: distinct homes are compared only between periods of the same length (a longer one always holds more), so the usual
 *    number is the average of the equal periods before. More than usual = twice that or more, whatever the company's size.
 *  - A busier COMPANY is not a busier area: when the homes outside the area at least doubled too (spring for a lawn company), it is not "more than usual".
 *  - A company with few jobs is looked at over a longer period, and the message names it.
 *  - Coverage honesty: too few homes with a map location, now or before, = no finding, and the reason says so.
 */
import { addDaysYmd, propertyAddressKey } from '@/lib/service-plans'
import { splitTypedUnit, stripCountry } from '@/lib/places-address'
import { developmentKey } from '@/lib/properties'
import { milesBetween, type RoutePoint } from '@/lib/route-order'
import { GOPHER } from '@/lib/gopher/settings'

export type LocatedFrom = 'job' | 'property' | 'project' | 'deal' | 'lead'

/** One piece of work at one address on one company day. */
export type WorkStop = {
  kind: 'job' | 'visit'
  day: string
  /** false = still to do ("coming up"); never counted as work done. */
  done: boolean
  address: string
  /** Used only when there is no address text to tell homes apart. */
  fallbackKey: string
  customerId: string | null
  point: RoutePoint | null
  locatedFrom: LocatedFrom | null
  neighborhood: string | null
  city: string | null
  zip: string | null
  /** A builder's lot. */
  builderLot: boolean
  jobCategory: string | null
  customerCategory: string | null
}

export type AreaFinding = {
  /** surge = at least twice the usual homes; steady = always a big part of the work. */
  kind: 'surge' | 'steady'
  name: string
  /** The name without its city, for the message. */
  shortName: string
  center: RoutePoint
  radiusMiles: number
  homes: number
  /** Days a crew was at one of them in the window (a job and its crew rows on the same day are one visit). */
  visits: number
  comingUp: number
  /** Homes there in an average period of the same length before. */
  usualHomes: number
  /** How many earlier periods that is the average of; one is not "usually". */
  comparedWith: number
  sharePct: number
  weeks: number
  from: string
  to: string
  customerIds: string[]
}

/** A job that cannot be counted: finished with no date on it, or its day has passed and it is still not marked started or done. */
export type LeftOutJob = { why: 'no_date' | 'not_marked_done'; jobCategory: string | null; customerCategory: string | null }

export type Coverage = { weeks: number; recentHomes: number; recentMapped: number; earlierHomes: number; earlierMapped: number; locatedFrom: Partial<Record<LocatedFrom, number>> }

type Home = { key: string; unit: string; point: RoutePoint | null; from: LocatedFrom | null; stops: WorkStop[] }

const homeKey = (s: WorkStop) => propertyAddressKey(stripCountry(s.address)) || s.fallbackKey

/** Work grouped by home. A location on any stop of a home places the whole home. */
function homesOf(stops: readonly WorkStop[], points: ReadonlyMap<string, { point: RoutePoint; from: LocatedFrom }>): Home[] {
  const by = new Map<string, Home>()
  for (const s of stops) {
    const key = homeKey(s)
    const at = points.get(key)
    const h = by.get(key) ?? { key, unit: s.customerId ?? key, point: at?.point ?? null, from: at?.from ?? null, stops: [] }
    h.stops.push(s)
    by.set(key, h)
  }
  return Array.from(by.values()).sort((a, b) => a.key.localeCompare(b.key))
}

const near = (homes: readonly Home[], c: RoutePoint) => homes.filter((h) => h.point && milesBetween(h.point, c) <= GOPHER.radiusMiles)
/** Homes that count: one per customer. */
const countHomes = (homes: readonly Home[]) => new Set(homes.map((h) => h.unit)).size

/** "Oak St" from "123 Oak St, Unit 4, Town, ST 00000"; null when the line is not a numbered street address. */
export function streetOf(address: string): string | null {
  const m = splitTypedUnit(address.split(',')[0] ?? '').street.match(/^\d+[a-z]?(?:-\d+)?\s+(\S.*)$/i)
  return m ? m[1].trim() : null
}
const zipOf = (s: WorkStop) => s.zip?.trim().slice(0, 5) || stripCountry(s.address).match(/\b(\d{5})(?:-\d{4})?\s*$/)?.[1] || null
/** The part before the state and ZIP in the address, when the record has no city of its own. */
function cityOf(s: WorkStop): string | null {
  if (s.city?.trim()) return s.city.trim()
  const parts = stripCountry(s.address).split(',').map((p) => p.trim()).filter(Boolean)
  return parts.length >= 3 && !/\d/.test(parts[parts.length - 2]) ? parts[parts.length - 2] : null
}

/** Typed by staff and shown in a push: one short line, no control characters. */
// eslint-disable-next-line no-control-regex
const oneLine = (v: string) => v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)

const named = (shortName: string, city?: string) => ({ shortName: oneLine(shortName), name: oneLine(city ? `${shortName}, ${city}` : shortName) })

function mostCommon(values: Array<string | null>, keyOf: (v: string) => string): { value: string; n: number } | null {
  const by = new Map<string, { value: string; n: number }>()
  for (const v of values) {
    const k = v ? keyOf(v) : ''
    if (!v || !k) continue
    const hit = by.get(k)
    if (hit) hit.n += 1
    else by.set(k, { value: v, n: 1 })
  }
  return Array.from(by.values()).sort((a, b) => b.n - a.n || a.value.localeCompare(b.value))[0] ?? null
}

/** Neighborhood (at least half the homes say so), else the most common street + city, else ZIP, else city. Never a coordinate. */
function areaName(homes: readonly Home[]): { name: string; shortName: string } | null {
  const first = homes.map((h) => h.stops[0])
  const lower = (v: string) => v.toLowerCase()
  const hood = mostCommon(homes.map((h) => h.stops.find((s) => s.neighborhood?.trim())?.neighborhood?.trim() ?? null), developmentKey)
  if (hood && hood.n * 2 >= homes.length) return named(hood.value)
  const street = mostCommon(first.map((s) => streetOf(s.address)), propertyAddressKey)
  if (street) {
    // The city of the homes ON that street: the area can cross a town line.
    const there = first.filter((s) => propertyAddressKey(streetOf(s.address)) === propertyAddressKey(street.value))
    const city = mostCommon(there.map(cityOf), lower)
    if (city) return named(street.value, city.value)
  }
  const zip = mostCommon(first.map(zipOf), lower)
  const city = mostCommon(first.map(cityOf), lower)
  return zip ? named(`ZIP ${zip.value}`) : city ? named(city.value) : null
}

export type AreaInput = { stops: readonly WorkStop[]; today: string }

type Periods = { weeks: number; stretched: boolean; from: string; recent: Home[]; before: Home[][]; earlier: Home[]; planned: Home[] }

/** The recent period, and the equal-length periods before it (oldest last; empty ones before the company's first work are dropped). */
function periodsOf({ stops, today }: AreaInput): Periods {
  const kept = stops.filter((s) => !s.builderLot)
  const points = new Map<string, { point: RoutePoint; from: LocatedFrom }>()
  for (const s of kept) if (s.point && s.locatedFrom && !points.has(homeKey(s))) points.set(homeKey(s), { point: s.point, from: s.locatedFrom })
  const done = kept.filter((s) => s.done && s.day <= today)
  const start = (weeks: number) => addDaysYmd(today, 1 - 7 * weeks)
  const between = (from: string, before: string | null) => homesOf(done.filter((s) => s.day >= from && (!before || s.day < before)), points)

  let weeks: number = GOPHER.recentWeeks
  while (weeks < GOPHER.maxWeeks && between(start(weeks), null).length < GOPHER.recentHomes) weeks += 1
  const count = Math.max(1, Math.floor(GOPHER.beforeWeeks / weeks))
  const before = Array.from({ length: count }, (_, i) => between(start(weeks * (i + 2)), start(weeks * (i + 1))))
  while (before.length && !before[before.length - 1].length) before.pop()
  return {
    weeks,
    stretched: weeks > GOPHER.recentWeeks,
    from: start(weeks),
    recent: between(start(weeks), null),
    before,
    earlier: between(start(weeks * (count + 1)), start(weeks)),
    planned: homesOf(kept.filter((s) => !s.done && s.day >= today), points),
  }
}

const placed = (homes: readonly Home[]) => homes.filter((h) => h.point)
const enoughMapped = (homes: readonly Home[]) => placed(homes).length * 100 >= GOPHER.minMappedPct * homes.length

export function areaCoverage(input: AreaInput): Coverage {
  const p = periodsOf(input)
  const locatedFrom: Coverage['locatedFrom'] = {}
  for (const h of p.recent) if (h.from) locatedFrom[h.from] = (locatedFrom[h.from] ?? 0) + 1
  return { weeks: p.weeks, recentHomes: p.recent.length, recentMapped: placed(p.recent).length, earlierHomes: p.earlier.length, earlierMapped: placed(p.earlier).length, locatedFrom }
}

/** The recent homes in areas a mile around their middle, densest first; each home is in one area. */
function clustersOf(homes: readonly Home[], minHomes: number): Array<{ inside: Home[]; center: RoutePoint }> {
  const around = homes.map((h) => homes.flatMap((o, i) => (milesBetween(h.point!, o.point!) <= GOPHER.radiusMiles ? [i] : [])))
  const left = new Set(homes.map((_, i) => i))
  const out: Array<{ inside: Home[]; center: RoutePoint }> = []
  while (left.size) {
    let best: Home[] = []
    let most = 0
    for (const i of Array.from(left)) {
      if (around[i].length <= most) continue
      const group = around[i].filter((o) => left.has(o)).map((o) => homes[o])
      const n = countHomes(group)
      if (n > most) { best = group; most = n }
    }
    if (most < minHomes) break
    const center = { lat: best.reduce((n, h) => n + h.point!.lat, 0) / best.length, lng: best.reduce((n, h) => n + h.point!.lng, 0) / best.length }
    const centred = near(homes.filter((_, i) => left.has(i)), center)
    const inside = countHomes(centred) >= most ? centred : best
    const taken = new Set(inside)
    homes.forEach((h, i) => { if (taken.has(h)) left.delete(i) })
    out.push({ inside, center })
  }
  return out
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

export function watchAreas(input: AreaInput): { findings: AreaFinding[]; nothing: string | null } {
  const p = periodsOf(input)
  const minHomes = p.stretched ? GOPHER.minHomesStretched : GOPHER.minHomes
  const period = `the last ${p.weeks} weeks`
  const none = (nothing: string) => ({ findings: [], nothing })
  if (p.recent.length < minHomes) return none(`Only ${plural(p.recent.length, 'home')} worked at in ${period}; at least ${minHomes} are needed.`)
  if (!enoughMapped(p.recent)) return none(`Only ${placed(p.recent).length} of ${plural(p.recent.length, 'home')} worked at in ${period} have a map location, too few to say where the work is.`)
  if (p.earlier.length < minHomes) return none(`Only ${plural(p.earlier.length, 'home')} worked at before ${period}, too few to know what is usual for this company.`)
  if (!enoughMapped(p.earlier)) return none(`Only ${placed(p.earlier).length} of ${plural(p.earlier.length, 'home')} worked at before ${period} have a map location, too few to compare with.`)

  const before = p.before.map(placed)
  const planned = placed(p.planned)
  const mapped = placed(p.recent)
  const average = (count: (period: Home[]) => number) => before.reduce((n, period) => n + count(period), 0) / before.length
  const findings: AreaFinding[] = []
  for (const { inside, center } of clustersOf(mapped, minHomes)) {
    const homes = countHomes(inside)
    const usualHomes = average((period) => countHomes(near(period, center)))
    const taken = new Set(inside)
    const elsewhere = countHomes(mapped.filter((h) => !taken.has(h)))
    const usualElsewhere = average((period) => { const there = new Set(near(period, center)); return countHomes(period.filter((h) => !there.has(h))) })
    const busierAllOver = elsewhere >= usualElsewhere * GOPHER.surgeTimes && elsewhere - usualElsewhere >= GOPHER.minHomesStretched
    const twice = homes >= usualHomes * GOPHER.surgeTimes
    // Scattered one-time work lands close together by chance, so two weeks of it need clearly more homes, not just twice a few.
    const surge = twice && !busierAllOver && (p.stretched || homes - usualHomes >= GOPHER.minHomes)
    const kind = surge ? 'surge' : !twice && homes * 100 >= GOPHER.steadySharePct * p.recent.length && homes >= usualHomes * GOPHER.steadyFloor ? 'steady' : null
    const name = areaName(inside)
    if (!kind || !name?.name) continue
    findings.push({
      kind,
      ...name,
      center,
      radiusMiles: GOPHER.radiusMiles,
      homes,
      visits: inside.reduce((n, h) => n + new Set(h.stops.map((s) => s.day)).size, 0),
      comingUp: countHomes(near(planned, center)),
      usualHomes: Math.round(usualHomes * 10) / 10,
      comparedWith: before.length,
      sharePct: Math.round((homes / p.recent.length) * 100),
      weeks: p.weeks,
      from: p.from,
      to: input.today,
      customerIds: Array.from(new Set(inside.flatMap((h) => h.stops.map((s) => s.customerId)).filter((x): x is string => !!x))),
    })
  }
  // More than usual is the news; always-busy areas come after.
  findings.sort((a, b) => Number(b.kind === 'surge') - Number(a.kind === 'surge') || b.homes - a.homes || a.name.localeCompare(b.name))
  return { findings, nothing: findings.length ? null : `No area stands out in the ${plural(p.recent.length, 'home')} worked at in ${period}.` }
}

// ---------------------------------------------------------------------------------------------------------------------
// Door knocking there
// ---------------------------------------------------------------------------------------------------------------------

/** `days` / `people` = how many different company days and reps the doors were logged on / by. */
export type AreaDoors = { doors: number; days: number; people: number; lastDay: string | null; workArea: { name: string; people: string[] } | null }

/** Already knocked in the last weeks = no door suggestion. One rep's single day never silences an area, whatever was logged. */
export const doorsWorthIt = (d: Pick<AreaDoors, 'doors' | 'days' | 'people'>): boolean => d.doors < GOPHER.knockedDoors || (d.days < 2 && d.people < 2)

// ---------------------------------------------------------------------------------------------------------------------
// Words, and when to say them again
// ---------------------------------------------------------------------------------------------------------------------

export type GopherAction = 'marketing' | 'doors'

const DO: Record<string, string> = { marketing: 'send marketing here', doors: 'send reps door to door here', 'marketing+doors': 'send marketing and door-to-door reps here' }

/** The number to compare with, never more than was counted: one earlier period is named, not called "usual"; "none" is a true zero. */
function compared(f: Pick<AreaFinding, 'usualHomes' | 'comparedWith' | 'weeks'>): string {
  if (f.comparedWith < 2) return `${f.usualHomes ? Math.round(f.usualHomes) : 'None'} in the ${f.weeks} weeks before`
  return `You usually do ${!f.usualHomes ? 'none' : f.usualHomes < 1 ? 'hardly any' : `about ${Math.round(f.usualHomes)}`}`
}

/** The suggestion as the person reads it: how many, where, since when, the usual number, what to do. No money, customer names or coordinates. */
export function areaMessage(f: Pick<AreaFinding, 'kind' | 'name' | 'shortName' | 'homes' | 'usualHomes' | 'comparedWith' | 'weeks'>, actions: readonly GopherAction[]): { title: string; body: string } {
  return {
    title: `${f.kind === 'surge' ? 'More work than usual' : 'Always busy'} near ${f.name}`,
    body: `${plural(f.homes, 'home')} near ${f.shortName} in the last ${f.weeks} weeks. ${compared(f)}. Good time to ${DO[actions.join('+')]}.`,
  }
}

/** What the person was told before (their own earlier notifications). */
export type ToldBefore = { at: string; center: RoutePoint | null; radiusMiles: number; homes: number; answer: 'not_now' | 'not_useful' | null }

export const ONE_PER_DAYS = 7
/** "Not useful" keeps an area quiet this many times longer, and growth does not bring it back. */
export const NOT_USEFUL_TIMES = 3
/** "Grows a lot": this many times the homes the person was last told about. */
export const GREW_TIMES = 1.5

const DAY_MS = 86_400_000
const daysSince = (iso: string, now: Date) => (now.getTime() - Date.parse(iso)) / DAY_MS

export const toldThisWeek = (told: readonly ToldBefore[], now: Date): boolean => told.some((t) => daysSince(t.at, now) < ONE_PER_DAYS)

/** The same area stays quiet for a while after it was mentioned. */
export function areaIsQuiet(f: Pick<AreaFinding, 'center' | 'radiusMiles' | 'homes'>, told: readonly ToldBefore[], now: Date): boolean {
  return told.some((t) => {
    if (!t.center || milesBetween(t.center, f.center) > Math.max(t.radiusMiles, f.radiusMiles)) return false
    if (t.answer === 'not_useful') return daysSince(t.at, now) < GOPHER.quietDays * NOT_USEFUL_TIMES
    return daysSince(t.at, now) < GOPHER.quietDays && f.homes < t.homes * GREW_TIMES
  })
}
