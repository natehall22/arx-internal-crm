import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import {
  DOOR_SOURCES,
  KNOCK_NOT_A_DOOR_SOURCES,
  LEAD_NOT_A_DOOR_SOURCES,
  ONE_DOOR_COUNT_EFFECTIVE_FROM,
  FIELD_KNOCK_SOURCE,
  knockSourceToLog,
  PAY_NOT_A_DOOR_SOURCES,
  knockIsDoor,
  leadCountsAsDoor,
  logsACanvassKnock,
  countBoardDoors,
  loadBoardDoors,
  splitWindow,
} from '@/lib/door-counts'
import {
  CANVASS_DOOR_SOURCES,
  CANVASS_NON_DOOR_DISPOSITION_SOURCES,
  isCanvassDoorEligible,
} from '@/lib/canvass-lead-attribution'
import { isCanvassDoorLead } from '@/lib/sales-metrics'
import { fetchPeriodMetricRows } from '@/lib/reporting/period-metrics'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const BEFORE = '2026-12-06T04:59:59.000Z'
const AT = ONE_DOOR_COUNT_EFFECTIVE_FROM
const AFTER = '2026-12-08T15:00:00.000Z'
const knock = (source: string | null, disposition: string | null, created_at: string) => ({ user_id: 'rep', created_at, source, disposition })

describe('one door rule (Known Redundancy #8 / #14)', () => {
  it('old names are the same functions and lists, not copies', () => {
    expect(isCanvassDoorEligible).toBe(logsACanvassKnock)
    expect(isCanvassDoorLead).toBe(leadCountsAsDoor)
    expect(CANVASS_DOOR_SOURCES).toBe(DOOR_SOURCES)
    expect(CANVASS_NON_DOOR_DISPOSITION_SOURCES).toBe(KNOCK_NOT_A_DOOR_SOURCES)
  })

  it('logs a knock vs counts a lead: only solar_import differs', () => {
    const cases: Array<[string | null, string | null, boolean, boolean]> = [
      // source, disposition, logsACanvassKnock, leadCountsAsDoor
      ['canvass', null, true, true],
      ['door_to_door', null, true, true],
      ['door_knock', null, true, true],
      [' CSV_Import ', null, true, true],
      ['web', 'hot_lead', false, false],
      ['inbound', 'not_home', false, false],
      ['call_center', 'hot_lead', false, false], // a phone contact is never a door (owner, 2026-12-02)
      ['solar_import', 'solar_home', true, false],
      [null, 'not_home', true, true],
      ['referral', null, false, false],
      ['referral', '', false, false],
    ]
    for (const [source, disp, logs, counts] of cases) {
      expect([source, disp, logsACanvassKnock({ source, canvass_disposition: disp })]).toEqual([source, disp, logs])
      expect([source, disp, leadCountsAsDoor({ source, canvass_disposition: disp })]).toEqual([source, disp, counts])
    }
    expect(Array.from(LEAD_NOT_A_DOOR_SOURCES).sort()).toEqual(['call_center', 'inbound', 'solar_import', 'web'])
  })

  it('matches SQL canvass_knock_is_door_eligible (rpt_canvass_doors) source for source', () => {
    // The NEWEST migration that (re)defines the function is the live one.
    const dir = join(process.cwd(), 'supabase/migrations')
    const marker = /FUNCTION\s+(public\.)?canvass_knock_is_door_eligible\s*\(/i
    const newest = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()
      .filter((f) => marker.test(readFileSync(join(dir, f), 'utf8'))).pop()!
    expect(newest).toBe('202612040010_door_rule_excludes_call_center.sql')
    const sql = readFileSync(join(dir, newest), 'utf8')
    const fn = sql.slice(sql.search(marker))
    const lists = Array.from(fn.matchAll(/IN \(([^)]*)\)/g)).slice(0, 2).map((m) => m[1].match(/'([^']+)'/g)!.map((x) => x.slice(1, -1)).sort())
    expect(lists[0]).toEqual(Array.from(DOOR_SOURCES).sort())
    expect(lists[1]).toEqual(Array.from(KNOCK_NOT_A_DOOR_SOURCES).sort())
  })
})

describe('the pay rule (knockIsDoor pay) — under the board-door rule every reader uses', () => {
  it('a call-center (phone) knock is never a door, for any purpose', () => {
    for (const purpose of ['display', 'pay'] as const) expect(knockIsDoor(knock('call_center', 'hot_lead', AFTER), purpose)).toBe(false)
  })

  it('pay never counts bulk CSV imports; display does (Reports until the view migration)', () => {
    expect(Array.from(PAY_NOT_A_DOOR_SOURCES)).toEqual(['csv_import'])
    expect(knockIsDoor(knock('csv_import', null, AFTER), 'pay')).toBe(false)
    expect(knockIsDoor(knock('csv_import', 'not_home', AFTER), 'pay')).toBe(false)
    expect(knockIsDoor(knock('csv_import', null, AFTER), 'display')).toBe(true)
    expect(knockIsDoor(knock('canvass', null, AFTER), 'pay')).toBe(true)
    expect(knockIsDoor(knock(null, 'not_home', AFTER), 'pay')).toBe(true)
    expect(knockIsDoor(knock('web', 'hot_lead', AFTER), 'pay')).toBe(false)
  })

  it('a rep knocking an imported pin in the field earns a door from the cutoff; bulk import rows never do', () => {
    // field knock on an imported pin, after the cutoff: logged as a field knock, counts for pay
    const NOW = new Date(AFTER)
    const src = knockSourceToLog('csv_import', true, AFTER, NOW)
    expect(src).toBe(FIELD_KNOCK_SOURCE)
    expect(knockIsDoor(knock(src, 'not_home', AFTER), 'pay')).toBe(true)
    expect(knockSourceToLog('CSV_IMPORT', true, AT, NOW)).toBe(FIELD_KNOCK_SOURCE)
    // before the cutoff: written exactly as before (no restating)
    expect(knockSourceToLog('csv_import', true, BEFORE, NOW)).toBe('csv_import')
    // not from the field (office forward, no knocked_at): keeps the lead's source
    expect(knockSourceToLog('csv_import', false, AFTER, NOW)).toBe('csv_import')
    // a phone clock more than 7 days off the server is treated as an office knock
    expect(knockSourceToLog('csv_import', true, '2026-12-16T15:00:01.000Z', NOW)).toBe('csv_import')
    expect(knockSourceToLog('csv_import', true, '2026-12-15T15:00:00.000Z', NOW)).toBe(FIELD_KNOCK_SOURCE)
    expect(knockSourceToLog('csv_import', true, 'not a date', NOW)).toBe('csv_import')
    // other sources are never rewritten
    for (const s of ['canvass', 'door_to_door', 'solar_import', 'call_center', 'web', null]) expect(knockSourceToLog(s, true, AFTER, NOW)).toBe(s)
    // the import route's own rows stay csv_import and never count for pay
    expect(knockIsDoor(knock('csv_import', null, AFTER), 'pay')).toBe(false)
  })

  it('the field knock path logs through knockSourceToLog; the import route never does', () => {
    const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')
    expect(read('app/api/canvass/lead/route.ts')).toMatch(/p_source: knockSourceToLog\(/)
    expect(read('app/api/canvass/import/route.ts')).toMatch(/source: 'csv_import'/)
    expect(read('app/api/canvass/import/route.ts')).not.toMatch(/knockSourceToLog/)
  })

  it('the readers that award money (and accountability, which must match heats) read with purpose pay', () => {
    const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')
    // KR-94 closed (owner, 2026-12-16): the setter-ramp pay gate, the field-update email and the morning update count
    // the board-door rule; the per-knock readers are gone.
    for (const f of ['lib/sync-setter-ramp-core.ts', 'lib/setter-field-update-email.ts', 'lib/morning-update-metrics.ts']) expect([f, /loadBoardDoors\(/.test(read(f))]).toEqual([f, true])
    expect(read('lib/door-counts.ts')).not.toMatch(/export async function loadDoorKnocks|export function knockCountsAsDoor/)
    // Heats (and every board) count doors through the board-door rule, which is the pay rule (CSV imports out),
    // placed by the server's receipt time.
    expect(read('lib/door-counts.ts')).toMatch(/knockIsDoor\(k, 'pay'\)/)
    expect(read('lib/sisu-heats.ts')).toMatch(/timeBasis: 'receipt'/)
    // accountability must match heats: the same board doors
    expect(read('app/api/admin/sisu/accountability/route.ts')).toMatch(/loadBoardDoors\(/)
  })

  it('the cutoff is Sunday 00:00 in the company zone (start of a Sisu / ramp week)', () => {
    const local = new Date(ONE_DOOR_COUNT_EFFECTIVE_FROM).toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', hour12: false })
    expect(local).toMatch(/^Sun/)
    expect(local).toMatch(/00$/)
  })
})


/** The same company, with `orgs.settings` failing to load. */
const settingsDown = (client: unknown) => {
  const down: any = new Proxy({}, { get: (_t, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => ok({ data: null, error: { message: 'timeout' } }) : () => down) })
  return { ...(client as object), from: (t: string) => (t === 'orgs' ? down : (client as { from: (t: string) => unknown }).from(t)) } as never
}

describe('a long window is read in pieces', () => {
  it('the pieces touch, cover the whole window once, and a month or less is one read as before', () => {
    expect(splitWindow('2026-12-01T00:00:00.000Z', '2026-12-28T00:00:00.000Z')).toEqual([['2026-12-01T00:00:00.000Z', '2026-12-28T00:00:00.000Z']])
    const p = splitWindow('2025-12-27T20:00:00.000Z', '2026-12-28T20:00:00.000Z')
    expect(p).toHaveLength(13)
    expect([p[0][0], p[12][1]]).toEqual(['2025-12-27T20:00:00.000Z', '2026-12-28T20:00:00.000Z'])
    p.slice(1).forEach(([start], i) => expect(start).toBe(p[i][1]))
  })
  it('"all time" (from 2020) is 13 longer pieces, not one for every month since', () => {
    const p = splitWindow('2019-12-31T00:00:00.000Z', '2026-12-28T20:00:00.000Z')
    expect(p).toHaveLength(13)
    expect([p[0][0], p[12][1]]).toEqual(['2019-12-31T00:00:00.000Z', '2026-12-28T20:00:00.000Z'])
    p.slice(1).forEach(([start], i) => expect(start).toBe(p[i][1]))
  })
  it('company settings that cannot be read are an error, never the 60-minute default', async () => {
    const db = createFakeDb({ canvass_knocks: [{ id: 'k', org_id: 'o', user_id: 'u', lead_id: 'p', created_at: '2026-12-01T12:00:00.000Z', source: 'canvass', disposition: 'not_home', leads: { lat: 1, lng: 1 } }] })
    const span = { start: '2026-12-01T00:00:00.000Z', end: '2026-12-02T00:00:00.000Z' }
    expect(await loadBoardDoors(db.client as never, 'o', span)).toHaveLength(1)
    await expect(loadBoardDoors(settingsDown(db.client), 'o', span)).rejects.toThrow('settings not readable')
    await expect(fetchPeriodMetricRows(settingsDown(db.client), { orgId: 'o', startIso: span.start, endIso: span.end, timeBasis: 'receipt' })).rejects.toThrow('settings not readable')
  })
  it('gives the doors one straight read gives, a repeat visit and a knock on a cut included', async () => {
    const start = '2026-01-01T00:00:00.000Z'
    const end = '2026-12-31T00:00:00.000Z'
    const cut = splitWindow(new Date(Date.parse(start) - 86_400_000).toISOString(), end)[4][0]
    const at = [...Array.from({ length: 1500 }, (_, i) => new Date(Date.parse(start) + i * 5.8 * 3_600_000).toISOString()), cut, new Date(Date.parse(cut) + 20 * 60_000).toISOString(), new Date(Date.parse(cut) - 20 * 60_000).toISOString()]
    const db = createFakeDb({ canvass_knocks: at.map((created_at, i) => ({ id: `k${String(i).padStart(4, '0')}`, org_id: 'o', user_id: 'u', lead_id: i >= 1500 ? 'same' : `p${i % 700}`, created_at, source: 'canvass', disposition: 'not_home', leads: { lat: 1, lng: 1 } })) }, { maxRows: 1000 })
    const doors = await loadBoardDoors(db.client as never, 'o', { start, end }, { repeatMinutes: 60 })
    const straight = countBoardDoors((db.tables.canvass_knocks as never[]).slice().sort((a: any, b: any) => (a.created_at < b.created_at ? -1 : 1)).map((k: any) => ({ ...k, lat: 1, lng: 1 })), { repeatMinutes: 60 }).filter((d) => d.at >= start && d.at < end)
    expect(doors).toEqual(straight)
    // The three knocks around the cut are one rep at one pin within an hour: one door, though two reads brought them.
    expect(doors.filter((d) => Math.abs(Date.parse(d.at) - Date.parse(cut)) < 30 * 60_000 && at.indexOf(d.at) >= 1500)).toHaveLength(1)
  })
})
