/**
 * Gopher watcher 1: "work is concentrating in one area" (owner Nathan, 2026-12-23). PURE: the company's work in, findings out. No
 * database, no clock, no AI: every number is counted here.
 *
 * A watcher is `Watcher<Input, Finding>`: `(input, settings) => { findings, nothing }`, where `nothing` says in plain words why there is
 * none. The next watcher is another such function called from lib/gopher/run.ts.
 *
 * The rules (each pinned in lib/__tests__/gopher-area.test.ts):
 *  - HOMES, not visits: a yard mowed four times is one home, and one customer with several homes in the area counts once.
 *  - A builder's lots are left out: 20 lots for one builder are not 20 homeowners.
 *  - Compared with the company's own normal: the area's share of recent homes against its share in the weeks before. A new surge and an
 *    area that has been busy all along are different messages.
 *  - Coverage honesty: too few homes with a map location (now OR in the weeks before, which would make anything look new) = no
 *    finding, and the reason says so. The recent share is taken over ALL recent homes, mapped or not, so it is never overstated.
 */
import { addDaysYmd, propertyAddressKey } from '@/lib/service-plans'
import { splitTypedUnit, stripCountry } from '@/lib/places-address'
import { developmentKey } from '@/lib/properties'
import { milesBetween, type RoutePoint } from '@/lib/route-order'
import type { GopherSettings } from '@/lib/gopher/settings'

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

export type Watcher<Input, Finding> = (input: Input, settings: GopherSettings) => { findings: Finding[]; nothing: string | null }

export type AreaFinding = {
  /** surge = well above the company's normal share; steady = busy through the whole comparison too. */
  kind: 'surge' | 'steady'
  name: string
  center: RoutePoint
  radiusMiles: number
  homes: number
  /** Days a crew was at one of them in the window (a job and its crew rows on the same day are one visit). */
  visits: number
  comingUp: number
  sharePct: number
  usualSharePct: number
  from: string
  to: string
  customerIds: string[]
}

export type Coverage = { recentHomes: number; recentMapped: number; earlierHomes: number; earlierMapped: number; locatedFrom: Partial<Record<LocatedFrom, number>> }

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

const near = (homes: readonly Home[], c: RoutePoint, miles: number) => homes.filter((h) => h.point && milesBetween(h.point, c) <= miles)
/** Homes that count: one per customer. */
const countHomes = (homes: readonly Home[]) => new Set(homes.map((h) => h.unit)).size
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0)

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
function areaName(homes: readonly Home[]): string | null {
  const first = homes.map((h) => h.stops[0])
  const lower = (v: string) => v.toLowerCase()
  const hood = mostCommon(homes.map((h) => h.stops.find((s) => s.neighborhood?.trim())?.neighborhood?.trim() ?? null), developmentKey)
  if (hood && hood.n * 2 >= homes.length) return hood.value
  const street = mostCommon(first.map((s) => streetOf(s.address)), propertyAddressKey)
  const city = mostCommon(first.map(cityOf), lower)
  if (street && city) return `${street.value}, ${city.value}`
  const zip = mostCommon(first.map(zipOf), lower)
  return zip ? `ZIP ${zip.value}` : (city?.value ?? null)
}

export type AreaInput = { stops: readonly WorkStop[]; today: string }

export function areaWindow(today: string, s: Pick<GopherSettings, 'recentDays' | 'baselineWeeks'>): { from: string; to: string; earlierFrom: string } {
  const from = addDaysYmd(today, -(s.recentDays - 1))
  return { from, to: today, earlierFrom: addDaysYmd(from, -7 * s.baselineWeeks) }
}

function pointsByHome(stops: readonly WorkStop[]) {
  const points = new Map<string, { point: RoutePoint; from: LocatedFrom }>()
  for (const s of stops) if (s.point && s.locatedFrom && !points.has(homeKey(s))) points.set(homeKey(s), { point: s.point, from: s.locatedFrom })
  return points
}

export function areaCoverage({ stops, today }: AreaInput, settings: GopherSettings): Coverage {
  const w = areaWindow(today, settings)
  const done = stops.filter((s) => !s.builderLot && s.done && s.day <= w.to)
  const points = pointsByHome(stops)
  const recent = homesOf(done.filter((s) => s.day >= w.from), points)
  const earlier = homesOf(done.filter((s) => s.day < w.from && s.day >= w.earlierFrom), points)
  const locatedFrom: Coverage['locatedFrom'] = {}
  for (const h of recent) if (h.from) locatedFrom[h.from] = (locatedFrom[h.from] ?? 0) + 1
  return { recentHomes: recent.length, recentMapped: recent.filter((h) => h.point).length, earlierHomes: earlier.length, earlierMapped: earlier.filter((h) => h.point).length, locatedFrom }
}

export const watchAreas: Watcher<AreaInput, AreaFinding> = ({ stops, today }, settings) => {
  const w = areaWindow(today, settings)
  const kept = stops.filter((s) => !s.builderLot)
  const points = pointsByHome(kept)
  const done = kept.filter((s) => s.done && s.day <= w.to)
  const recent = homesOf(done.filter((s) => s.day >= w.from), points)
  const earlier = homesOf(done.filter((s) => s.day < w.from && s.day >= w.earlierFrom), points)
  const none = (nothing: string) => ({ findings: [], nothing })

  const mapped = recent.filter((h) => h.point)
  const earlierMapped = earlier.filter((h) => h.point)
  if (recent.length < settings.minHomes) return none(`Only ${recent.length} home${recent.length === 1 ? '' : 's'} worked at in the last ${settings.recentDays} days; at least ${settings.minHomes} are needed.`)
  if (mapped.length * 100 < settings.minMappedPct * recent.length) return none(`Only ${mapped.length} of ${recent.length} homes worked at in the last ${settings.recentDays} days have a map location, too few to say where the work is.`)
  if (earlier.length < settings.minHomes) return none(`Only ${earlier.length} home${earlier.length === 1 ? '' : 's'} in the ${settings.baselineWeeks} weeks before, too few to know what is normal for this company.`)
  if (earlierMapped.length * 100 < settings.minMappedPct * earlier.length) return none(`Only ${earlierMapped.length} of ${earlier.length} homes in the ${settings.baselineWeeks} weeks before have a map location, too few to compare with.`)

  const middle = addDaysYmd(w.earlierFrom, Math.floor((7 * settings.baselineWeeks) / 2))
  const planned = homesOf(kept.filter((s) => !s.done && s.day >= today), points)
  const findings: AreaFinding[] = []
  let left = mapped
  while (left.length > 0) {
    // The densest mile: the home with the most homes around it, then centred on those homes.
    let best: Home[] = []
    for (const h of left) {
      const around = near(left, h.point!, settings.radiusMiles)
      if (countHomes(around) > countHomes(best)) best = around
    }
    const center = { lat: best.reduce((n, h) => n + h.point!.lat, 0) / best.length, lng: best.reduce((n, h) => n + h.point!.lng, 0) / best.length }
    const area = near(left, center, settings.radiusMiles)
    const inside = countHomes(area) >= countHomes(best) ? area : best
    const homes = countHomes(inside)
    if (homes < settings.minHomes) break
    left = left.filter((h) => !inside.includes(h))

    const share = homes / recent.length
    if (share * 100 < settings.minSharePct) continue
    const before = near(earlierMapped, center, settings.radiusMiles)
    const usual = countHomes(before) / earlierMapped.length
    const half = Math.ceil(settings.minHomes / 2)
    const allAlong = [before.filter((h) => h.stops.some((s) => s.day < middle)), before.filter((h) => h.stops.some((s) => s.day >= middle))].every((hs) => countHomes(hs) >= half)
    const kind = share >= usual * settings.surgeTimes ? 'surge' : allAlong ? 'steady' : share > usual ? 'surge' : null
    const name = oneLine(areaName(inside) ?? '')
    if (!kind || !name) continue
    findings.push({
      kind,
      name,
      center,
      radiusMiles: settings.radiusMiles,
      homes,
      visits: inside.reduce((n, h) => n + new Set(h.stops.map((s) => s.day)).size, 0),
      comingUp: countHomes(near(planned, center, settings.radiusMiles)),
      sharePct: pct(homes, recent.length),
      usualSharePct: pct(countHomes(before), earlierMapped.length),
      from: w.from,
      to: w.to,
      customerIds: Array.from(new Set(inside.flatMap((h) => h.stops.map((s) => s.customerId)).filter((x): x is string => !!x))),
    })
  }
  findings.sort((a, b) => b.homes - a.homes || a.name.localeCompare(b.name))
  return { findings, nothing: findings.length ? null : `No area stands out in the ${recent.length} homes worked at in the last ${settings.recentDays} days (it takes ${settings.minHomes} homes and ${settings.minSharePct}% of them).` }
}

// ---------------------------------------------------------------------------------------------------------------------
// Door knocking there
// ---------------------------------------------------------------------------------------------------------------------

/** `days` / `people` = how many different company days and reps the doors were logged on / by. */
export type AreaDoors = { doors: number; days: number; people: number; lastDay: string | null; workArea: { name: string; people: string[] } | null }

/** Already knocked in the last weeks = no door suggestion. One rep's single day never silences an area, whatever was logged. */
export const doorsWorthIt = (d: Pick<AreaDoors, 'doors' | 'days' | 'people'>, s: Pick<GopherSettings, 'knockedDoors'>): boolean => d.doors < s.knockedDoors || (d.days < 2 && d.people < 2)

// ---------------------------------------------------------------------------------------------------------------------
// Words, and when to say them again
// ---------------------------------------------------------------------------------------------------------------------

export type GopherAction = 'marketing' | 'doors'

const homesWord = (n: number) => `${n} home${n === 1 ? '' : 's'}`
const shortDay = (ymd: string) => `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8, 10))}`

/** The suggestion as the person reads it. No money, no customer names, no coordinates. `limited` = counted over this person's work categories only. */
export function areaMessage(f: AreaFinding, actions: readonly GopherAction[], doors: AreaDoors | null, s: GopherSettings, limited = false): { title: string; body: string } {
  const lines = [
    `Crews worked at ${homesWord(f.homes)} around ${f.name} from ${shortDay(f.from)} to ${shortDay(f.to)} (${f.visits} visit${f.visits === 1 ? '' : 's'}). That is ${f.sharePct}% of ${limited ? 'recent homes in your work categories' : 'your recent homes'}.`,
    f.kind === 'steady' ? `It has been a busy area for the last ${s.baselineWeeks} weeks too (${f.usualSharePct}%).` : `In the ${s.baselineWeeks} weeks before, it was ${f.usualSharePct}%.`,
  ]
  if (f.comingUp > 0) lines.push(`${homesWord(f.comingUp)} there ${f.comingUp === 1 ? 'is' : 'are'} coming up.`)
  if (actions.includes('marketing')) lines.push('Consider sending marketing to this area.')
  if (actions.includes('doors')) {
    lines.push(`Consider sending door-to-door reps ${actions.includes('marketing') ? 'too' : 'here'}.`)
    if (doors) lines.push(doors.doors === 0 ? `No doors logged there in the last ${s.knockDays} days.` : `${doors.doors} door${doors.doors === 1 ? '' : 's'} logged there in the last ${s.knockDays} days, last on ${shortDay(doors.lastDay!)}.`)
    if (doors?.workArea) lines.push(`It is in the ${doors.workArea.name} work area, assigned to ${doors.workArea.people.join(', ')}.`)
  }
  return { title: f.kind === 'steady' ? `Busy area: ${f.name}` : `More work than usual around ${f.name}`, body: lines.join(' ') }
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
export function areaIsQuiet(f: Pick<AreaFinding, 'center' | 'radiusMiles' | 'homes'>, told: readonly ToldBefore[], now: Date, s: Pick<GopherSettings, 'quietDays'>): boolean {
  return told.some((t) => {
    if (!t.center || milesBetween(t.center, f.center) > Math.max(t.radiusMiles, f.radiusMiles)) return false
    if (t.answer === 'not_useful') return daysSince(t.at, now) < s.quietDays * NOT_USEFUL_TIMES
    return daysSince(t.at, now) < s.quietDays && f.homes < t.homes * GREW_TIMES
  })
}
