import { readFileSync } from 'fs'
import { join } from 'path'
import {
  DOOR_SOURCES,
  KNOCK_NOT_A_DOOR_SOURCES,
  LEAD_NOT_A_DOOR_SOURCES,
  ONE_DOOR_COUNT_EFFECTIVE_FROM,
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

  it('logs a knock vs counts a lead: only call_center and solar_import differ', () => {
    const cases: Array<[string | null, string | null, boolean, boolean]> = [
      // source, disposition, logsACanvassKnock, leadCountsAsDoor
      ['canvass', null, true, true],
      ['door_to_door', null, true, true],
      ['door_knock', null, true, true],
      [' CSV_Import ', null, true, true],
      ['web', 'hot_lead', false, false],
      ['inbound', 'not_home', false, false],
      ['call_center', 'hot_lead', true, false],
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
    const sql = readFileSync(join(process.cwd(), 'supabase/migrations/202608250002_dashboard_door_counts_from_knocks.sql'), 'utf8')
    const fn = sql.slice(sql.indexOf('FUNCTION public.canvass_knock_is_door_eligible'))
    const lists = Array.from(fn.matchAll(/IN \(([^)]*)\)/g)).slice(0, 2).map((m) => m[1].match(/'([^']+)'/g)!.map((x) => x.slice(1, -1)).sort())
    expect(lists[0]).toEqual(Array.from(DOOR_SOURCES).sort())
    expect(lists[1]).toEqual(Array.from(KNOCK_NOT_A_DOOR_SOURCES).sort())
  })
})

describe('knockCountsAsDoor — forward-only cutoff', () => {
  it('source_only readers (Sisu heats, accountability, setter ramp) keep their old rule before the cutoff', () => {
    expect(knockCountsAsDoor(knock('csv_import', 'not_home', BEFORE), 'source_only')).toBe(false)
    expect(knockCountsAsDoor(knock(null, 'not_home', BEFORE), 'source_only')).toBe(false)
    expect(knockCountsAsDoor(knock('canvass', null, BEFORE), 'source_only')).toBe(true)
    // from the cutoff on, the one rule
    expect(knockCountsAsDoor(knock('csv_import', 'not_home', AT), 'source_only')).toBe(true)
    expect(knockCountsAsDoor(knock(null, 'not_home', AFTER), 'source_only')).toBe(true)
    expect(knockCountsAsDoor(knock('web', 'hot_lead', AFTER), 'source_only')).toBe(false)
  })

  it('lead_rule reader (setter field-update email) keeps call_center / solar_import out before the cutoff only', () => {
    expect(knockCountsAsDoor(knock('call_center', 'hot_lead', BEFORE), 'lead_rule')).toBe(false)
    expect(knockCountsAsDoor(knock('solar_import', 'not_home', BEFORE), 'lead_rule')).toBe(false)
    expect(knockCountsAsDoor(knock('call_center', 'hot_lead', AFTER), 'lead_rule')).toBe(true)
    expect(knockCountsAsDoor(knock('solar_import', 'not_home', AFTER), 'lead_rule')).toBe(true)
  })

  it('rpt readers (dashboard, /sisu, scorecard) are the one rule on both sides', () => {
    for (const at of [BEFORE, AFTER]) {
      expect(knockCountsAsDoor(knock('csv_import', null, at), 'rpt')).toBe(true)
      expect(knockCountsAsDoor(knock('solar_import', 'x', at), 'rpt')).toBe(knockIsDoor({ source: 'solar_import', disposition: 'x' }))
    }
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
    const rows = await loadDoorKnocks(admin, 'org-1', { start: '2026-12-01T00:00:00.000Z', end: '2026-12-10T00:00:00.000Z' }, { legacy: 'source_only' })
    expect(rows).toHaveLength(2)
    expect(calls).toContainEqual(['from', ['canvass_knocks']])
    expect(calls).toContainEqual(['eq', ['org_id', 'org-1']])
    expect(calls.some(([m]) => m === 'lt')).toBe(true)
    expect(calls.some(([m]) => m === 'lte')).toBe(false)
  })

  it('pages past 1,000 rows and honours userId + inclusive end', async () => {
    const many = Array.from({ length: 2500 }, () => knock('canvass', 'not_home', AFTER))
    const { admin, calls } = fakeAdmin(many)
    const n = await countUserDoorKnocks(admin, 'org-1', 'rep', { start: new Date(BEFORE), end: new Date(AFTER), endInclusive: true }, 'source_only')
    expect(n).toBe(2500)
    expect(calls).toContainEqual(['eq', ['user_id', 'rep']])
    expect(calls.filter(([m]) => m === 'lte')).toHaveLength(3)
  })
})
