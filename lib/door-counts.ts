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
