/**
 * "How many doors did this rep knock" — the ONE answer (Nathan, 2026-12-02).
 *
 * The truth is `canvass_knocks`: one row per knock, `user_id` = the rep actually at the door, resolved at write
 * time (app/api/canvass/lead/route.ts). A knock counts as a door when `canvass_knock_is_door_eligible` says so
 * (SQL, 202608250002) — the same test `rpt_canvass_doors` applies, which the dashboard (org total AND per member),
 * /sisu, the goals scorecard, the morning update and Reports already read. {@link knockIsDoor} is its TS twin.
 *
 * Two lists, one module (Known Redundancy #14):
 *  - LOGS A KNOCK (write side): {@link logsACanvassKnock} — does a disposition on this lead write a canvass_knocks
 *    row. web / inbound / call_center are kept out; a real re-knock of a Solar Home pin is a door.
 *  - COUNTS ON READ for LEAD rows (channel attribution, lead-based stats): {@link leadCountsAsDoor} — additionally
 *    keeps the bulk-created solar_import pins (nobody knocked them) out.
 *
 * Purpose: money readers (Sisu heats, setter-ramp pay gate) never count csv_import knocks
 * ({@link PAY_NOT_A_DOOR_SOURCES}); display readers count every eligible knock.
 *
 * Forward-only: readers that used a different rule before this change (source-only lists in Sisu heats,
 * accountability and the setter ramp; the setter field-update email's lead rule) keep that rule for knocks made
 * before {@link ONE_DOOR_COUNT_EFFECTIVE_FROM}, so weeks already shown, screenshotted or paid never restate.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'

/** Sources that are a door with or without a disposition. Mirrors SQL canvass_knock_is_door_eligible. */
export const DOOR_SOURCES = new Set(['door_to_door', 'canvass', 'door_knock', 'csv_import'])

/**
 * A disposition alone never makes a door for these: inbound leads (CRM edits / bad data) and call-center (phone)
 * contacts, which are never doors anywhere (owner, 2026-12-02). Write gate AND read rule; SQL twin
 * canvass_knock_is_door_eligible (202612040010).
 */
export const KNOCK_NOT_A_DOOR_SOURCES = new Set(['web', 'inbound', 'call_center'])

/** Solar Home pins bulk-created from solar_installs/solar_candidates (2026-10-01). */
export const SOLAR_IMPORT_LEAD_SOURCE = 'solar_import'

/** Read side for LEAD rows: the write-side list plus the bulk Solar pins (nobody knocked them). */
export const LEAD_NOT_A_DOOR_SOURCES = new Set([...Array.from(KNOCK_NOT_A_DOOR_SOURCES), SOLAR_IMPORT_LEAD_SOURCE])

function norm(source: string | null | undefined): string {
  return String(source ?? '').trim().toLowerCase()
}

/** LOGS A KNOCK: whether a disposition on this lead writes a canvass_knocks row. */
export function logsACanvassKnock(lead: { source?: string | null; canvass_disposition?: string | null }): boolean {
  const src = norm(lead.source)
  if (DOOR_SOURCES.has(src)) return true
  return Boolean(lead.canvass_disposition) && !KNOCK_NOT_A_DOOR_SOURCES.has(src)
}

/** COUNTS ON READ for a LEAD row (not a knock): channel attribution and lead-based stats. */
export function leadCountsAsDoor(lead: { source?: string | null; canvass_disposition?: string | null }): boolean {
  const src = norm(lead.source)
  if (DOOR_SOURCES.has(src)) return true
  return Boolean(lead.canvass_disposition) && !LEAD_NOT_A_DOOR_SOURCES.has(src)
}

/**
 * Sources whose knocks never count toward MONEY (Sisu heats, the setter-ramp pay gate, anything that awards pay):
 * a bulk CSV import logs one knock per row under the importer (app/api/canvass/import/route.ts). Display readers
 * still show them. (call_center is out for every reader via KNOCK_NOT_A_DOOR_SOURCES.)
 */
export const PAY_NOT_A_DOOR_SOURCES = new Set(['csv_import'])

/** What a door count is used for: `display` (dashboards, reports, screens) or `pay` (anything that awards money). */
export type DoorPurpose = 'display' | 'pay'

/**
 * A canvass_knocks row counts as a door. `display` = TS twin of SQL canvass_knock_is_door_eligible /
 * rpt_canvass_doors; `pay` = the same minus {@link PAY_NOT_A_DOOR_SOURCES}.
 */
export function knockIsDoor(knock: { source?: string | null; disposition?: string | null }, purpose: DoorPurpose = 'display'): boolean {
  if (purpose === 'pay' && PAY_NOT_A_DOOR_SOURCES.has(norm(knock.source))) return false
  return logsACanvassKnock({ source: knock.source, canvass_disposition: knock.disposition })
}

/**
 * Knocks made at or after this instant are counted by {@link knockIsDoor} everywhere. Before it, each reader keeps
 * the rule it always used ({@link LegacyDoorRule}). Sunday 2026-12-06 00:00 in the company's zone — the start of a
 * Sisu week (Sun–Sat) and of the setter-ramp week.
 * RELEASE STEP (CLAUDE.md Known Redundancy #8): it MUST still be in the future on the day this deploys. If the
 * release is later, move it to the next Sunday 00:00 in the company's zone in the release commit. The test only
 * checks it is a Sunday midnight and later than the commit that set it (no wall clock in the shared suite).
 */
export const ONE_DOOR_COUNT_EFFECTIVE_FROM = '2026-12-06T05:00:00.000Z'

/** A phone's knocked_at further than this from the server clock is not trusted as a field knock. */
export const FIELD_KNOCK_MAX_CLOCK_SKEW_MS = 7 * 24 * 60 * 60 * 1000

/** Source written on a knock a rep made in the field on a pin that came from a bulk import. */
export const FIELD_KNOCK_SOURCE = 'canvass'

/**
 * The source to log on a knock. A rep at the door in the canvass app (`fromField`: the request carries the app's
 * own knocked_at) on an IMPORTED pin made a real door, so from the cutoff on the knock is logged as a field knock
 * and earns credit like any other. Every other knock keeps the lead's source: the import route's own bulk rows stay
 * csv_import (never pay), and knocks before the cutoff are written exactly as before (nothing restates).
 */
export function knockSourceToLog(
  leadSource: string | null | undefined,
  fromField: boolean,
  knockedAt: string | Date,
  now: Date = new Date(),
  effectiveFrom = ONE_DOOR_COUNT_EFFECTIVE_FROM,
): string | null {
  const at = typeof knockedAt === 'string' ? Date.parse(knockedAt) : knockedAt.getTime()
  // knocked_at comes from the phone: a time outside now ± 7 days is not trusted as a field knock (treated as an
  // office one, so it keeps the lead's source and earns no pay credit).
  const plausible = Number.isFinite(at) && Math.abs(at - now.getTime()) <= FIELD_KNOCK_MAX_CLOCK_SKEW_MS
  if (fromField && plausible && norm(leadSource) === 'csv_import' && at >= Date.parse(effectiveFrom)) return FIELD_KNOCK_SOURCE
  return leadSource ?? null
}

/**
 * The rule a reader applied to knocks before the cutoff:
 *  - `none`: already the one rule (dashboard, /sisu page, scorecard) — nothing changes.
 *  - `source_only`: source IN (door_to_door, canvass, door_knock) — Sisu heats sync, accountability, setter ramp.
 *  - `lead_rule`: {@link leadCountsAsDoor} on the knock's source — the setter field-update email.
 */
export type LegacyDoorRule = 'none' | 'source_only' | 'lead_rule'

/** Who reads door counts and how: purpose from the cutoff on, legacy rule before it. */
export type DoorReader = { purpose: DoorPurpose; legacy: LegacyDoorRule }

const LEGACY_SOURCE_ONLY = new Set(['door_to_door', 'canvass', 'door_knock'])

export type DoorKnockRow = { user_id: string | null; created_at: string; source: string | null; disposition: string | null }

/** Whether one knock counts as a door for this reader. */
export function knockCountsAsDoor(knock: DoorKnockRow, reader: DoorReader, effectiveFrom = ONE_DOOR_COUNT_EFFECTIVE_FROM): boolean {
  const at = Date.parse(knock.created_at)
  if (reader.legacy === 'none' || !Number.isFinite(at) || at >= Date.parse(effectiveFrom)) return knockIsDoor(knock, reader.purpose)
  if (reader.legacy === 'source_only') return LEGACY_SOURCE_ONLY.has(norm(knock.source))
  return leadCountsAsDoor({ source: knock.source, canvass_disposition: knock.disposition })
}

export type DoorWindow = {
  start: Date | string
  end: Date | string
  /** End is inclusive (`lte`) — only for a caller that always counted that way. Default exclusive. */
  endInclusive?: boolean
}

const iso = (d: Date | string) => (typeof d === 'string' ? new Date(d).toISOString() : d.toISOString())

/**
 * Every knock in a window (paged — a window can exceed 1000 rows), filtered by {@link knockCountsAsDoor}.
 * Service-role client: canvass_knocks has no member policies.
 */
export async function loadDoorKnocks(
  admin: SupabaseClient,
  orgId: string,
  window: DoorWindow,
  opts: DoorReader & { userId?: string },
): Promise<DoorKnockRow[]> {
  const rows = await fetchSupabaseAllPages<DoorKnockRow>((from, to) => {
    let q = admin
      .from('canvass_knocks')
      .select('id, user_id, created_at, source, disposition')
      .eq('org_id', orgId)
      .gte('created_at', iso(window.start))
    q = window.endInclusive ? q.lte('created_at', iso(window.end)) : q.lt('created_at', iso(window.end))
    if (opts.userId) q = q.eq('user_id', opts.userId)
    return q.order('created_at', { ascending: true }).order('id', { ascending: true }).range(from, to)
  })
  return rows.filter((k) => knockCountsAsDoor(k, { purpose: opts.purpose, legacy: opts.legacy }))
}

/** Doors one rep knocked in a window. */
export async function countUserDoorKnocks(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  window: DoorWindow,
  reader: DoorReader,
): Promise<number> {
  return (await loadDoorKnocks(admin, orgId, window, { ...reader, userId })).length
}

// ─── Board doors: the ranked door count (Sisu boards, heats, dashboard) ─────────────────────────────────────────────
//
// Owner rules (Nathan, 2026-12-15):
//  - A door needs a map pin: the knock's lead has coordinates. Knocks on a pin with no lat/lng never count.
//  - Bulk CSV imports never count (purpose 'pay'); phone contacts never count (knockIsDoor).
//  - A return visit counts: a knock is a door unless the SAME rep already has a COUNTED knock on the SAME pin in the
//    previous `repeatMinutes` (company setting `orgs.settings.sisu.doorRepeatMinutes`, default
//    {@link DOOR_REPEAT_MINUTES_DEFAULT}). 10:00 + 10:20 = 1 door; 10:00 + 13:00 = 2 doors. The window is measured from
//    the last counted knock, so 10:00, 10:50, 11:10 = 2 doors (10:00 and 11:10).
//  - Contests (heats) place a knock in a window by the SERVER's receipt time (`received_at`), never the phone's clock;
//    display boards place it by the knock time (`created_at`).

/** Minutes after a counted knock during which the same rep's next knock on the same pin is the same visit. */
export const DOOR_REPEAT_MINUTES_DEFAULT = 60
/** How far before a window board doors are read back, so a chain of repeat visits is judged from its start. */
export const DOOR_LOOKBACK_MINUTES = 24 * 60
/** Largest repeat window a company may set (one day). */
export const DOOR_REPEAT_MINUTES_MAX = 24 * 60

/** The company's repeat window (`settings.sisu.doorRepeatMinutes`, whole minutes 0..1440), else the default. */
export function doorRepeatMinutes(settings: unknown): number {
  const sisu = settings && typeof settings === 'object' ? (settings as Record<string, unknown>).sisu : null
  const raw = sisu && typeof sisu === 'object' ? (sisu as Record<string, unknown>).doorRepeatMinutes : undefined
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN
  if (!Number.isFinite(n) || n < 0 || n > DOOR_REPEAT_MINUTES_MAX) return DOOR_REPEAT_MINUTES_DEFAULT
  return Math.floor(n)
}

/** Which clock places a knock in a window: the knock time (display boards) or the server's receipt time (contests). */
export type DoorTimeBasis = 'knock' | 'receipt'

export type BoardKnock = {
  id: string
  user_id: string | null
  lead_id: string | null
  created_at: string
  received_at?: string | null
  source: string | null
  disposition: string | null
  /** The pin's coordinates (leads.lat / leads.lng). */
  lat: number | string | null | undefined
  lng: number | string | null | undefined
}

export type BoardDoor = {
  user_id: string
  lead_id: string
  /** When the door happened on the chosen clock (ISO). */
  at: string
  /** The visit's disposition: a contact disposition if any knock of the visit had one, else the counted knock's. */
  disposition: string | null
}

const coord = (v: unknown) => (v === null || v === undefined || v === '' ? NaN : Number(v))

/** The knock has a map pin with real coordinates. */
export function knockHasPin(k: Pick<BoardKnock, 'lead_id' | 'lat' | 'lng'>): boolean {
  return !!k.lead_id && Number.isFinite(coord(k.lat)) && Number.isFinite(coord(k.lng))
}

const basisTime = (k: BoardKnock, basis: DoorTimeBasis) => (basis === 'receipt' ? k.received_at || k.created_at : k.created_at)

/**
 * The ONE board-door rule, pure. Knocks may come in any order. Returns one row per door. A visit's knocks are grouped
 * by the knock time (`created_at`); `basis` only decides the `at` each door carries (callers drop doors outside their
 * window AFTER this runs, so a knock just before the window still suppresses its repeat inside it).
 */
export function countBoardDoors(
  knocks: BoardKnock[],
  opts: { repeatMinutes: number; basis?: DoorTimeBasis; isContact?: (disposition: string | null) => boolean }
): BoardDoor[] {
  const basis = opts.basis ?? 'knock'
  const windowMs = Math.max(0, opts.repeatMinutes) * 60_000
  const eligible = knocks
    .filter((k) => k.user_id && knockHasPin(k) && knockIsDoor(k, 'pay') && Number.isFinite(Date.parse(k.created_at)))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const lastCounted = new Map<string, { atMs: number; door: BoardDoor }>()
  const doors: BoardDoor[] = []
  for (const k of eligible) {
    const key = `${k.user_id}|${k.lead_id}`
    const atMs = Date.parse(k.created_at)
    const prev = lastCounted.get(key)
    if (prev && atMs - prev.atMs < windowMs) {
      // Same visit: not a second door, but a contact made on the return tap still makes the visit a contact.
      if (opts.isContact && !opts.isContact(prev.door.disposition) && opts.isContact(k.disposition)) prev.door.disposition = k.disposition
      continue
    }
    const door: BoardDoor = { user_id: k.user_id as string, lead_id: k.lead_id as string, at: basisTime(k, basis), disposition: k.disposition }
    lastCounted.set(key, { atMs, door })
    doors.push(door)
  }
  return doors
}

/** Missing `received_at` (migration 202612150010 not applied yet): contests fall back to the knock time. */
function missingReceivedAt(error: unknown): boolean {
  const e = error as { code?: string; message?: string } | null
  return !!e && (e.code === '42703' || e.code === 'PGRST204') && String(e.message ?? '').includes('received_at')
}

/**
 * Board doors in a window `[start, end)`, read from `canvass_knocks` with each knock's pin. Reads a full day before
 * `start` so a chain of visits (8:40, 9:30, 10:20) is judged from its first knock. Service-role
 * client: canvass_knocks has no member policies. `repeatMinutes` left out = read from the company's settings.
 */
export async function loadBoardDoors(
  admin: SupabaseClient,
  orgId: string,
  window: { start: Date | string; end: Date | string },
  opts: { basis?: DoorTimeBasis; repeatMinutes?: number; userId?: string; isContact?: (disposition: string | null) => boolean } = {}
): Promise<BoardDoor[]> {
  let repeatMinutes = opts.repeatMinutes
  if (repeatMinutes === undefined) {
    const { data } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
    repeatMinutes = doorRepeatMinutes((data as { settings?: unknown } | null)?.settings)
  }
  const basis = opts.basis ?? 'knock'
  const startIso = iso(window.start)
  const endIso = iso(window.end)
  // Whether a knock counts depends on the chain before it, so read back a full day (at least twice the window).
  const lookbackMinutes = Math.max(DOOR_LOOKBACK_MINUTES, 2 * repeatMinutes)
  const lookbackIso = new Date(Date.parse(startIso) - lookbackMinutes * 60_000).toISOString()
  const cols = 'id, user_id, lead_id, created_at, source, disposition, leads(lat, lng)'

  type Raw = Omit<BoardKnock, 'lat' | 'lng'> & { leads?: { lat?: unknown; lng?: unknown } | Array<{ lat?: unknown; lng?: unknown }> | null }
  const read = (timeCol: 'created_at' | 'received_at', withReceived: boolean, nullReceived = false) =>
    fetchSupabaseAllPages<Raw>((from, to) => {
      let q = admin
        .from('canvass_knocks')
        .select(withReceived ? `${cols}, received_at` : cols)
        .eq('org_id', orgId)
      if (nullReceived) q = q.is('received_at', null)
      q = q.gte(timeCol, lookbackIso).lt(timeCol, endIso)
      if (opts.userId) q = q.eq('user_id', opts.userId)
      return q.order(timeCol, { ascending: true }).order('id', { ascending: true }).range(from, to) as never
    })

  let raw: Raw[]
  if (basis === 'receipt') {
    try {
      // Receipt time where the server stamped one; older rows (before the column existed) by their knock time.
      const [stamped, legacy] = await Promise.all([read('received_at', true), read('created_at', true, true)])
      raw = [...stamped, ...legacy]
    } catch (error) {
      if (!missingReceivedAt(error)) throw error
      raw = await read('created_at', false)
    }
  } else {
    raw = await read('created_at', false)
  }

  const knocks: BoardKnock[] = raw.map((r) => {
    const pin = Array.isArray(r.leads) ? r.leads[0] : r.leads
    return { ...r, lat: (pin?.lat ?? null) as BoardKnock['lat'], lng: (pin?.lng ?? null) as BoardKnock['lng'] }
  })
  const startMs = Date.parse(startIso)
  const endMs = Date.parse(endIso)
  return countBoardDoors(knocks, { repeatMinutes, basis, isContact: opts.isContact }).filter((d) => {
    const t = Date.parse(d.at)
    return t >= startMs && t < endMs
  })
}
