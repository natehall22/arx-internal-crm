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
 *    row. Only web / inbound are kept out; a real re-knock of a Solar Home pin is a door.
 *  - COUNTS ON READ for LEAD rows (channel attribution, lead-based stats): {@link leadCountsAsDoor} — additionally
 *    keeps call_center leads and the bulk-created solar_import pins (nobody knocked them) out.
 *
 * Forward-only: readers that used a different rule before this change (source-only lists in Sisu heats,
 * accountability and the setter ramp; the setter field-update email's lead rule) keep that rule for knocks made
 * before {@link ONE_DOOR_COUNT_EFFECTIVE_FROM}, so weeks already shown, screenshotted or paid never restate.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'

/** Sources that are a door with or without a disposition. Mirrors SQL canvass_knock_is_door_eligible. */
export const DOOR_SOURCES = new Set(['door_to_door', 'canvass', 'door_knock', 'csv_import'])

/** Write side: a disposition alone never logs a knock for these (CRM edits / bad data on inbound leads). */
export const KNOCK_NOT_A_DOOR_SOURCES = new Set(['web', 'inbound'])

/** Solar Home pins bulk-created from solar_installs/solar_candidates (2026-10-01). */
export const SOLAR_IMPORT_LEAD_SOURCE = 'solar_import'

/** Read side for LEAD rows: the write-side list plus phone contacts and bulk Solar pins (nobody knocked them). */
export const LEAD_NOT_A_DOOR_SOURCES = new Set([...Array.from(KNOCK_NOT_A_DOOR_SOURCES), 'call_center', SOLAR_IMPORT_LEAD_SOURCE])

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

/** A canvass_knocks row counts as a door: TS twin of SQL canvass_knock_is_door_eligible / rpt_canvass_doors. */
export function knockIsDoor(knock: { source?: string | null; disposition?: string | null }): boolean {
  return logsACanvassKnock({ source: knock.source, canvass_disposition: knock.disposition })
}

/**
 * Knocks made at or after this instant are counted by {@link knockIsDoor} everywhere. Before it, each reader keeps
 * the rule it always used ({@link LegacyDoorRule}). Sunday 2026-12-06 00:00 in the company's zone — the start of a Sisu
 * week (Sun–Sat) and of the setter-ramp week. Move it to the first Sunday after deploy if this ships later.
 */
export const ONE_DOOR_COUNT_EFFECTIVE_FROM = '2026-12-06T05:00:00.000Z'

/**
 * The rule a reader applied before the cutoff:
 *  - `rpt`: already the one rule (dashboard, /sisu page, scorecard) — nothing changes.
 *  - `source_only`: source IN (door_to_door, canvass, door_knock) — Sisu heats sync, accountability, setter ramp.
 *  - `lead_rule`: {@link leadCountsAsDoor} on the knock's source — the setter field-update email.
 */
export type LegacyDoorRule = 'rpt' | 'source_only' | 'lead_rule'

const LEGACY_SOURCE_ONLY = new Set(['door_to_door', 'canvass', 'door_knock'])

export type DoorKnockRow = { user_id: string | null; created_at: string; source: string | null; disposition: string | null }

/** Whether one knock counts as a door for a reader whose pre-cutoff rule was `legacy`. */
export function knockCountsAsDoor(knock: DoorKnockRow, legacy: LegacyDoorRule, effectiveFrom = ONE_DOOR_COUNT_EFFECTIVE_FROM): boolean {
  const at = Date.parse(knock.created_at)
  if (legacy === 'rpt' || !Number.isFinite(at) || at >= Date.parse(effectiveFrom)) return knockIsDoor(knock)
  if (legacy === 'source_only') return LEGACY_SOURCE_ONLY.has(norm(knock.source))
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
  opts: { legacy: LegacyDoorRule; userId?: string },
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
  return rows.filter((k) => knockCountsAsDoor(k, opts.legacy))
}

/** Doors one rep knocked in a window. */
export async function countUserDoorKnocks(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  window: DoorWindow,
  legacy: LegacyDoorRule,
): Promise<number> {
  return (await loadDoorKnocks(admin, orgId, window, { legacy, userId })).length
}
