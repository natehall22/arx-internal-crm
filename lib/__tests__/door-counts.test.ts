import { execFileSync } from 'child_process'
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
  countUserDoorKnocks,
  knockCountsAsDoor,
  knockIsDoor,
  leadCountsAsDoor,
  loadDoorKnocks,
  logsACanvassKnock,
} from '@/lib/door-counts'
import {
  CANVASS_DOOR_SOURCES,
  CANVASS_NON_DOOR_DISPOSITION_SOURCES,
  isCanvassDoorEligible,
} from '@/lib/canvass-lead-attribution'
import { isCanvassDoorLead } from '@/lib/sales-metrics'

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

describe('knockCountsAsDoor — forward-only cutoff', () => {
  it('source_only readers (Sisu heats, accountability, setter ramp) keep their old rule before the cutoff', () => {
    expect(knockCountsAsDoor(knock('csv_import', 'not_home', BEFORE), { purpose: 'display', legacy: 'source_only' })).toBe(false)
    expect(knockCountsAsDoor(knock(null, 'not_home', BEFORE), { purpose: 'display', legacy: 'source_only' })).toBe(false)
    expect(knockCountsAsDoor(knock('canvass', null, BEFORE), { purpose: 'display', legacy: 'source_only' })).toBe(true)
    // from the cutoff on, the one rule
    expect(knockCountsAsDoor(knock('csv_import', 'not_home', AT), { purpose: 'display', legacy: 'source_only' })).toBe(true)
    expect(knockCountsAsDoor(knock(null, 'not_home', AFTER), { purpose: 'display', legacy: 'source_only' })).toBe(true)
    expect(knockCountsAsDoor(knock('web', 'hot_lead', AFTER), { purpose: 'display', legacy: 'source_only' })).toBe(false)
  })

  it('lead_rule reader (setter field-update email) keeps solar_import out before the cutoff only', () => {
    expect(knockCountsAsDoor(knock('solar_import', 'not_home', BEFORE), { purpose: 'display', legacy: 'lead_rule' })).toBe(false)
    expect(knockCountsAsDoor(knock('solar_import', 'not_home', AFTER), { purpose: 'display', legacy: 'lead_rule' })).toBe(true)
  })

  it('a call-center (phone) knock is never a door, for any reader, either side of the cutoff', () => {
    for (const at of [BEFORE, AT, AFTER]) {
      for (const purpose of ['display', 'pay'] as const) {
        for (const legacy of ['none', 'source_only', 'lead_rule'] as const) {
          expect(knockCountsAsDoor(knock('call_center', 'hot_lead', at), { purpose, legacy })).toBe(false)
        }
      }
    }
  })

  it('rpt readers (dashboard, /sisu, scorecard) are the one rule on both sides', () => {
    for (const at of [BEFORE, AFTER]) {
      expect(knockCountsAsDoor(knock('csv_import', null, at), { purpose: 'display', legacy: 'none' })).toBe(true)
      expect(knockCountsAsDoor(knock('solar_import', 'x', at), { purpose: 'display', legacy: 'none' })).toBe(knockIsDoor({ source: 'solar_import', disposition: 'x' }))
    }
  })

  it('money readers never count bulk CSV imports, before or after the cutoff', () => {
    const pay = { purpose: 'pay' as const, legacy: 'source_only' as const }
    expect(Array.from(PAY_NOT_A_DOOR_SOURCES)).toEqual(['csv_import'])
    for (const at of [BEFORE, AT, AFTER]) {
      expect(knockCountsAsDoor(knock('csv_import', null, at), pay)).toBe(false)
      expect(knockCountsAsDoor(knock('csv_import', 'not_home', at), pay)).toBe(false)
      expect(knockCountsAsDoor(knock('call_center', 'hot_lead', at), pay)).toBe(false)
      expect(knockCountsAsDoor(knock('canvass', null, at), pay)).toBe(true)
    }
    // from the cutoff, pay = the display rule minus those two (disposition-only field knocks now count)
    expect(knockCountsAsDoor(knock(null, 'not_home', AFTER), pay)).toBe(true)
    expect(knockCountsAsDoor(knock('web', 'hot_lead', AFTER), pay)).toBe(false)
    // the same imported knock still shows on display screens
    expect(knockCountsAsDoor(knock('csv_import', null, AFTER), { purpose: 'display', legacy: 'source_only' })).toBe(true)
  })

  it('a rep knocking an imported pin in the field earns a door from the cutoff; bulk import rows never do', () => {
    // field knock on an imported pin, after the cutoff: logged as a field knock, counts for pay
    const NOW = new Date(AFTER)
    const src = knockSourceToLog('csv_import', true, AFTER, NOW)
    expect(src).toBe(FIELD_KNOCK_SOURCE)
    expect(knockCountsAsDoor(knock(src, 'not_home', AFTER), { purpose: 'pay', legacy: 'source_only' })).toBe(true)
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
    expect(knockCountsAsDoor(knock('csv_import', null, AFTER), { purpose: 'pay', legacy: 'none' })).toBe(false)
  })

  it('the field knock path logs through knockSourceToLog; the import route never does', () => {
    const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')
    expect(read('app/api/canvass/lead/route.ts')).toMatch(/p_source: knockSourceToLog\(/)
    expect(read('app/api/canvass/import/route.ts')).toMatch(/source: 'csv_import'/)
    expect(read('app/api/canvass/import/route.ts')).not.toMatch(/knockSourceToLog/)
  })

  it('the readers that award money (and accountability, which must match heats) read with purpose pay', () => {
    const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')
    for (const f of ['app/api/sisu/sync/route.ts', 'lib/sync-setter-ramp-core.ts', 'app/api/admin/sisu/accountability/route.ts']) {
      const src = read(f)
      expect([f, /purpose: 'pay'/.test(src), /purpose: 'display'/.test(src)]).toEqual([f, true, false])
    }
  })

  it('the cutoff is later than the commit that set it (no wall clock: the release step keeps it ahead of the deploy)', () => {
    let changedAt: string | null = null
    try {
      changedAt = execFileSync('git', ['log', '-1', '--format=%cI', "-GONE_DOOR_COUNT_EFFECTIVE_FROM = '", '--', 'lib/door-counts.ts'], { encoding: 'utf8' }).trim() || null
    } catch { changedAt = null } // no git (tarball build): nothing to compare against
    if (changedAt) expect(Date.parse(ONE_DOOR_COUNT_EFFECTIVE_FROM)).toBeGreaterThan(Date.parse(changedAt))
  })

  it('the cutoff is Sunday 00:00 in the company zone (start of a Sisu / ramp week)', () => {
    const local = new Date(ONE_DOOR_COUNT_EFFECTIVE_FROM).toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', hour12: false })
    expect(local).toMatch(/^Sun/)
    expect(local).toMatch(/00$/)
  })
})

function fakeAdmin(rows: Array<Record<string, unknown>>, pageSize = 1000) {
  const calls: Array<[string, unknown[]]> = []
  const builder: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'gte', 'lt', 'lte', 'order']) {
    builder[m] = (...args: unknown[]) => {
      calls.push([m, args])
      return builder
    }
  }
  builder.range = (from: number, to: number) => {
    calls.push(['range', [from, to]])
    return Promise.resolve({ data: rows.slice(from, Math.min(to + 1, from + pageSize)), error: null })
  }
  const admin = {
    from: (t: string) => {
      calls.push(['from', [t]])
      return builder
    },
  }
  return { admin: admin as never, calls }
}

describe('loadDoorKnocks / countUserDoorKnocks', () => {
  it('reads canvass_knocks org-scoped, exclusive end by default, filters by the rule', async () => {
    const { admin, calls } = fakeAdmin([knock('canvass', null, BEFORE), knock('csv_import', 'x', BEFORE), knock('csv_import', 'x', AFTER)])
    const rows = await loadDoorKnocks(admin, 'org-1', { start: '2026-12-01T00:00:00.000Z', end: '2026-12-10T00:00:00.000Z' }, { purpose: 'display', legacy: 'source_only' })
    expect(rows).toHaveLength(2)
    expect(calls).toContainEqual(['from', ['canvass_knocks']])
    expect(calls).toContainEqual(['eq', ['org_id', 'org-1']])
    expect(calls.some(([m]) => m === 'lt')).toBe(true)
    expect(calls.some(([m]) => m === 'lte')).toBe(false)
  })

  it('pages past 1,000 rows and honours userId + inclusive end', async () => {
    const many = Array.from({ length: 2500 }, () => knock('canvass', 'not_home', AFTER))
    const { admin, calls } = fakeAdmin(many)
    const n = await countUserDoorKnocks(admin, 'org-1', 'rep', { start: new Date(BEFORE), end: new Date(AFTER), endInclusive: true }, { purpose: 'pay', legacy: 'source_only' })
    expect(n).toBe(2500)
    expect(calls).toContainEqual(['eq', ['user_id', 'rep']])
    expect(calls.filter(([m]) => m === 'lte')).toHaveLength(3)
  })
})
