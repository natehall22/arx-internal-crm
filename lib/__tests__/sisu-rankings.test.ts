/** @jest-environment node */
/**
 * Sisu Phase 1 (owner decisions, Nathan 2026-12-15): ONE ranking function, Team / Region / National from the manager
 * chain, counts only, the board-door rule (pin required, CSV out, 60-minute return-visit window), receipt time for
 * contests, sits / cancelled sales from the reporting views, DST-correct company days, heat input rules.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { defaultLeaderboardScope, resolveScopeMembers, type OrgPerson } from '@/lib/dashboard-member-scope'
import { countBoardDoors, DOOR_REPEAT_MINUTES_DEFAULT, doorRepeatMinutes, loadBoardDoors, type BoardKnock } from '@/lib/door-counts'
import { assignRanks, laneForPerson, movementCutoff, rankReps } from '@/lib/reporting/rankings'
import { cleanHeatInput, heatDay, heatWindow, HEAT_METRICS, mayPutMoneyOnHeat } from '@/lib/sisu-heat-input'
import { formatReward } from '@/lib/incentive-metrics'
import { heatWindowExclusive, recordHeatProgress, settleEndedHeats } from '@/lib/sisu-heats'

jest.mock('@/lib/push-apns', () => ({ sendPushToUserBackground: jest.fn() }))

const NY = 'America/New_York'
const p = (id: string, role: string, manager: string | null = null, extra: Partial<OrgPerson> = {}): OrgPerson => ({
  id,
  full_name: `Name ${id}`,
  role,
  manager_user_id: manager,
  show_in_reports: true,
  active: true,
  ...extra,
})

// owner ─ rm (regional) ─ sm (sales manager) ─ rep1, rep2
//                       └ sm2 ─ rep3
//       └ rep4 (reports straight to the owner)
const PEOPLE = [
  p('owner', 'owner'),
  p('rm', 'regional_manager', 'owner'),
  p('sm', 'sales_manager', 'rm'),
  p('rep1', 'sales_rep', 'sm'),
  p('rep2', 'canvasser', 'sm'),
  p('sm2', 'setter_manager', 'rm'),
  p('rep3', 'setter', 'sm2'),
  p('rep4', 'sales_rep', 'owner'),
]
const ids = (s: Set<string>) => Array.from(s).sort()

describe('scope: manager chain (team / region / national)', () => {
  it("a rep's team is their manager's team (the manager plus everyone under them)", () => {
    expect(ids(resolveScopeMembers(PEOPLE, 'rep1', 'team').memberIds)).toEqual(['rep1', 'rep2', 'sm'])
  })
  it('a manager sees their own team, the whole chain below', () => {
    expect(ids(resolveScopeMembers(PEOPLE, 'rm', 'team').memberIds)).toEqual(['rep1', 'rep2', 'rep3', 'rm', 'sm', 'sm2'])
  })
  it('region = the nearest regional manager above, plus everyone under them', () => {
    const r = resolveScopeMembers(PEOPLE, 'rep3', 'region')
    expect(r.rootId).toBe('rm')
    expect(r.fallback).toBe(false)
    expect(ids(r.memberIds)).toEqual(['rep1', 'rep2', 'rep3', 'rm', 'sm', 'sm2'])
  })
  it('no regional manager above → the top of the chain stands in (flagged)', () => {
    const r = resolveScopeMembers(PEOPLE, 'rep4', 'region')
    expect(r.rootId).toBe('owner')
    expect(r.fallback).toBe(true)
    expect(r.memberIds.size).toBe(PEOPLE.length)
  })
  it('national = everyone in THIS company only', () => {
    expect(ids(resolveScopeMembers(PEOPLE, 'rep1', 'national').memberIds)).toEqual(ids(new Set(PEOPLE.map((x) => x.id))))
  })
  it('a manager id from another company is ignored; a cycle never loops', () => {
    const people = [p('a', 'sales_rep', 'outsider'), p('b', 'sales_rep', 'c'), p('c', 'sales_rep', 'b')]
    expect(ids(resolveScopeMembers(people, 'a', 'team').memberIds)).toEqual(['a'])
    expect(ids(resolveScopeMembers(people, 'b', 'team').memberIds)).toEqual(['b', 'c'])
    expect(resolveScopeMembers(people, 'b', 'region').fallback).toBe(true)
  })
  it('owners are company-wide like admins; regional managers default to region; others team', () => {
    expect(defaultLeaderboardScope('owner')).toBe('national')
    expect(defaultLeaderboardScope('admin')).toBe('national')
    expect(defaultLeaderboardScope('regional_manager')).toBe('region')
    expect(defaultLeaderboardScope('canvasser')).toBe('team')
  })
  it('boards: setters (incl. inside sales by custom-role name) and closers (incl. sales managers); owners/ops not ranked', () => {
    expect(laneForPerson({ role: 'canvasser' })).toBe('setters')
    expect(laneForPerson({ role: 'regional_setter_manager' })).toBe('setters')
    expect(laneForPerson({ role: 'custom', customRoleName: 'Inside Sales' })).toBe('setters')
    expect(laneForPerson({ role: 'sales_manager' })).toBe('closers')
    expect(laneForPerson({ role: 'closer' })).toBe('closers')
    for (const r of ['owner', 'admin', 'operations', 'sub', 'field_tech']) expect(laneForPerson({ role: r })).toBeNull()
  })
})

describe('ties share a rank', () => {
  it('1, 1, 3 — tied people listed by name', () => {
    const r = assignRanks([
      { full_name: 'Cy', value: 5 },
      { full_name: 'Al', value: 5 },
      { full_name: 'Bo', value: 2 },
      { full_name: 'Di', value: 0 },
    ])
    expect(r.map((x) => [x.full_name, x.rank])).toEqual([['Al', 1], ['Cy', 1], ['Bo', 3], ['Di', 4]])
  })
})

const k = (id: string, created_at: string, over: Partial<BoardKnock> = {}): BoardKnock => ({
  id,
  user_id: 'u1',
  lead_id: 'L1',
  created_at,
  source: 'canvass',
  disposition: 'not_home',
  lat: 35.4,
  lng: -80.6,
  ...over,
})

describe('doors: pin required, CSV out, 60-minute return-visit window', () => {
  const count = (knocks: BoardKnock[], repeatMinutes = DOOR_REPEAT_MINUTES_DEFAULT) => countBoardDoors(knocks, { repeatMinutes }).length
  it('10:00 and 10:20 on the same pin = 1 door', () => {
    expect(count([k('a', '2026-12-15T15:00:00Z'), k('b', '2026-12-15T15:20:00Z')])).toBe(1)
  })
  it('10:00 and 13:00 on the same pin = 2 doors (a return visit later in the day counts)', () => {
    expect(count([k('a', '2026-12-15T15:00:00Z'), k('b', '2026-12-15T18:00:00Z')])).toBe(2)
  })
  it('the window runs from the last COUNTED knock: 10:00, 10:50, 11:10 = 2 doors', () => {
    expect(count([k('c', '2026-12-15T16:10:00Z'), k('a', '2026-12-15T15:00:00Z'), k('b', '2026-12-15T15:50:00Z')])).toBe(2)
  })
  it('exactly 60 minutes later is a new visit', () => {
    expect(count([k('a', '2026-12-15T15:00:00Z'), k('b', '2026-12-15T16:00:00Z')])).toBe(2)
  })
  it('another rep, or another pin, is its own door', () => {
    expect(count([k('a', '2026-12-15T15:00:00Z'), k('b', '2026-12-15T15:05:00Z', { user_id: 'u2' }), k('c', '2026-12-15T15:06:00Z', { lead_id: 'L2' })])).toBe(3)
  })
  it('no coordinates = no door; CSV imports and phone contacts never count', () => {
    expect(count([k('a', '2026-12-15T15:00:00Z', { lat: null, lng: null })])).toBe(0)
    expect(count([k('a', '2026-12-15T15:00:00Z', { lead_id: null })])).toBe(0)
    expect(count([k('a', '2026-12-15T15:00:00Z', { source: 'csv_import' })])).toBe(0)
    expect(count([k('a', '2026-12-15T15:00:00Z', { source: 'call_center', disposition: 'hot_lead' })])).toBe(0)
  })
  it('a contact made on the return tap keeps the visit a contact', () => {
    const doors = countBoardDoors([k('a', '2026-12-15T15:00:00Z'), k('b', '2026-12-15T15:10:00Z', { disposition: 'talked' })], {
      repeatMinutes: 60,
      isContact: (d) => d === 'talked',
    })
    expect(doors).toHaveLength(1)
    expect(doors[0].disposition).toBe('talked')
  })
  it('the window is a company setting (sisu.doorRepeatMinutes), 60 by default, garbage = default', () => {
    expect(doorRepeatMinutes(null)).toBe(60)
    expect(doorRepeatMinutes({ sisu: { doorRepeatMinutes: 30 } })).toBe(30)
    expect(doorRepeatMinutes({ sisu: { doorRepeatMinutes: '0' } })).toBe(0)
    expect(doorRepeatMinutes({ sisu: { doorRepeatMinutes: -5 } })).toBe(60)
    expect(doorRepeatMinutes({ sisu: { doorRepeatMinutes: 99999 } })).toBe(60)
    expect(count([k('a', '2026-12-15T15:00:00Z'), k('b', '2026-12-15T15:20:00Z')], 10)).toBe(2)
  })
})

function knockDb(knocks: Array<Record<string, unknown>>, settings: unknown = {}) {
  return createFakeDb(
    {
      orgs: [{ id: 'org-a', settings, timezone: NY }],
      leads: [
        { id: 'L1', org_id: 'org-a', lat: 35.4, lng: -80.6 },
        { id: 'L2', org_id: 'org-a', lat: 35.5, lng: -80.7 },
      ],
      canvass_knocks: knocks,
    },
    { relations: { canvass_knocks: { leads: { table: 'leads', fk: 'lead_id' } } } }
  )
}
const kr = (id: string, created_at: string, over: Record<string, unknown> = {}) => ({
  id, org_id: 'org-a', user_id: 'u1', lead_id: 'L1', created_at, source: 'canvass', disposition: 'not_home', ...over,
})

describe('loadBoardDoors: windows, look-back, receipt time', () => {
  const window = { start: '2026-12-15T15:00:00.000Z', end: '2026-12-16T05:00:00.000Z' }
  it('a knock just before the window still suppresses its repeat inside it', async () => {
    const db = knockDb([kr('a', '2026-12-15T14:50:00Z'), kr('b', '2026-12-15T15:10:00Z'), kr('c', '2026-12-15T17:00:00Z')])
    const doors = await loadBoardDoors(db.client as never, 'org-a', window)
    expect(doors.map((d) => d.at)).toEqual(['2026-12-15T17:00:00Z'])
  })
  it('a chain that starts before the window is judged from its first knock (read back a full day)', async () => {
    const start = '2026-12-15T15:00:00.000Z' // 10:00 local
    const w = { start, end: '2026-12-16T05:00:00.000Z' }
    // 9:30 counted, 10:20 is its repeat, 11:10 is a new visit
    let db = knockDb([kr('a', '2026-12-15T14:30:00Z'), kr('b', '2026-12-15T15:20:00Z'), kr('c', '2026-12-15T16:10:00Z')])
    expect((await loadBoardDoors(db.client as never, 'org-a', w)).map((d) => d.at)).toEqual(['2026-12-15T16:10:00Z'])
    // 8:40 counted, 9:30 its repeat, 10:20 a new visit — a 60-minute read-back would miss 8:40 and drop 10:20
    db = knockDb([kr('a', '2026-12-15T13:40:00Z'), kr('b', '2026-12-15T14:30:00Z'), kr('c', '2026-12-15T15:20:00Z')])
    expect((await loadBoardDoors(db.client as never, 'org-a', w)).map((d) => d.at)).toEqual(['2026-12-15T15:20:00Z'])
  })
  it('contests use the server receipt time: a phone-backdated knock cannot land in a past window', async () => {
    // knocked "yesterday" on the phone, received today → in today's contest window, not yesterday's
    const db = knockDb([
      kr('a', '2026-12-14T16:00:00Z', { received_at: '2026-12-15T16:00:00Z' }),
      // an old row from before the column existed: its knock time stands in
      kr('b', '2026-12-15T18:00:00Z', { received_at: null, lead_id: 'L2' }),
    ])
    const today = await loadBoardDoors(db.client as never, 'org-a', window, { basis: 'receipt' })
    expect(today.map((d) => d.at).sort()).toEqual(['2026-12-15T16:00:00Z', '2026-12-15T18:00:00Z'])
    const yesterday = await loadBoardDoors(db.client as never, 'org-a', { start: '2026-12-14T05:00:00Z', end: '2026-12-15T05:00:00Z' }, { basis: 'receipt' })
    expect(yesterday).toEqual([])
    // the display board keeps the knock time
    const shown = await loadBoardDoors(db.client as never, 'org-a', { start: '2026-12-14T05:00:00Z', end: '2026-12-15T05:00:00Z' })
    expect(shown).toHaveLength(1)
  })
  it('before the migration (no received_at column) contests fall back to the knock time', async () => {
    const db = knockDb([kr('a', '2026-12-15T16:00:00Z')])
    const base = db.client as any
    const real = base.from.bind(base)
    const client = {
      ...base,
      from: (t: string) => {
        const q = real(t)
        if (t !== 'canvass_knocks') return q
        const select = q.select.bind(q)
        q.select = (cols: string) => {
          const b = select(cols)
          if (cols.includes('received_at')) {
            const range = b.range.bind(b)
            b.range = async (...a: unknown[]) => {
              await range(...(a as [number, number]))
              return { data: null, error: { code: '42703', message: 'column canvass_knocks.received_at does not exist' } }
            }
          }
          return b
        }
        return q
      },
    }
    const doors = await loadBoardDoors(client as never, 'org-a', window, { basis: 'receipt' })
    expect(doors).toHaveLength(1)
  })
})

describe('company days and movement (DST)', () => {
  it('March: the movement cutoff is local midnight after spring-forward', () => {
    const start = new Date('2026-03-08T05:00:00.000Z') // Sun Mar 8 00:00 EST
    const end = new Date('2026-03-10T04:00:00.000Z')
    const m = movementCutoff(start, end, NY, new Date('2026-03-09T15:00:00.000Z'))
    expect(m).toEqual({ since: '2026-03-09T04:00:00.000Z', window: 'today' }) // Mon 00:00 EDT
  })
  it('November: the cutoff is local midnight after fall-back', () => {
    const start = new Date('2026-11-01T04:00:00.000Z') // Sun Nov 1 00:00 EDT
    const end = new Date('2026-11-03T05:00:00.000Z')
    expect(movementCutoff(start, end, NY, new Date('2026-11-02T15:00:00.000Z'))).toEqual({ since: '2026-11-02T05:00:00.000Z', window: 'today' })
  })
  it('a one-day period has no movement; a past period compares against its last day', () => {
    expect(movementCutoff(new Date('2026-12-15T05:00:00Z'), new Date('2026-12-16T05:00:00Z'), NY, new Date('2026-12-15T20:00:00Z'))).toEqual({ since: null, window: null })
    expect(movementCutoff(new Date('2026-12-06T05:00:00Z'), new Date('2026-12-13T05:00:00Z'), NY, new Date('2026-12-15T20:00:00Z'))).toEqual({
      since: '2026-12-12T05:00:00.000Z',
      window: 'last_day',
    })
  })
  it('heat days: the start is local midnight, the end is the end of the local day (March and November)', () => {
    expect(heatWindow('2026-03-08', '2026-03-08', NY)).toEqual({ starts_at: '2026-03-08T05:00:00.000Z', ends_at: '2026-03-09T03:59:59.999Z' })
    expect(heatWindow('2026-11-01', '2026-11-01', NY)).toEqual({ starts_at: '2026-11-01T04:00:00.000Z', ends_at: '2026-11-02T04:59:59.999Z' })
    expect(heatDay('2026-11-02T04:59:59.999Z', NY)).toBe('2026-11-01')
    expect(heatWindowExclusive({ starts_at: '2026-11-01T04:00:00.000Z', ends_at: '2026-11-02T04:59:59.999Z' }).endIso).toBe('2026-11-02T05:00:00.000Z')
  })
})

describe('heat input: allowlist, dates, threshold, status, roles, money gate', () => {
  const ok = { name: 'December doors', trigger_metric: 'doors_knocked', threshold: 200, reward_type: 'recognition', starts_at: '2026-12-01', ends_at: '2026-12-31', status: 'active' }
  const ctx = { mode: 'create' as const, canSetMoney: false, timeZone: NY }
  it('a valid recognition heat from a non-payroll admin is accepted, dates in the company zone', () => {
    const r = cleanHeatInput(ok, ctx)
    expect(r).toMatchObject({ ok: true, row: { trigger_metric: 'doors_knocked', reward_amount: null, starts_at: '2026-12-01T05:00:00.000Z', ends_at: '2027-01-01T04:59:59.999Z', eligible_roles: [] } })
  })
  it('only the board metrics are allowed (no revenue)', () => {
    expect(HEAT_METRICS).toEqual(['doors_knocked', 'inspections_set', 'inspections_sat', 'closed_sales', 'soft_wash_sales'])
    for (const m of ['closed_revenue', 'close_rate', 'upgrade_attached', 'soft_wash_sales', 'x']) expect(cleanHeatInput({ ...ok, trigger_metric: m }, ctx)).toMatchObject({ ok: false, status: 400 })
  })
  it('rejects bad threshold, status, roles and dates', () => {
    for (const threshold of [0, -1, 'abc', 2_000_000]) expect(cleanHeatInput({ ...ok, threshold }, ctx).ok).toBe(false)
    expect(cleanHeatInput({ ...ok, status: 'paid' }, ctx).ok).toBe(false)
    expect(cleanHeatInput({ ...ok, eligible_roles: ['setter', 'god'] }, ctx).ok).toBe(false)
    expect(cleanHeatInput({ ...ok, starts_at: '2026-12-31', ends_at: '2026-12-01' }, ctx).ok).toBe(false)
    expect(cleanHeatInput({ ...ok, starts_at: '2026-12-01T00:00:00Z' }, ctx).ok).toBe(false)
    expect(cleanHeatInput({ ...ok, name: '  ' }, ctx).ok).toBe(false)
  })
  it('only owners / admins may put money on a heat (operations may not, though it is a payroll role)', () => {
    expect(mayPutMoneyOnHeat({ role: 'admin' })).toBe(true)
    expect(mayPutMoneyOnHeat({ role: 'owner' })).toBe(true)
    expect(mayPutMoneyOnHeat({ role: 'operations' })).toBe(false)
    expect(mayPutMoneyOnHeat({ role: 'operations', is_super_admin: true })).toBe(true)
    expect(mayPutMoneyOnHeat({ role: 'sales_manager' })).toBe(false)
  })
  it('a gift card reads as a gift card with its value, never as cash', () => {
    expect(formatReward({ reward_type: 'gift_card', reward_amount: 50, reward_note: 'Amazon' })).toBe('Gift card · $50')
    expect(formatReward({ reward_type: 'gift_card', reward_amount: null, reward_note: 'Amazon card' })).toBe('Amazon card')
    expect(formatReward({ reward_type: 'cash', reward_amount: 100, reward_note: null })).toBe('$100 Cash')
    expect(formatReward({ reward_type: 'recognition', reward_amount: null, reward_note: null })).toBe('Recognition')
  })
  it('cash or gift-card money needs a payroll admin (403 otherwise); a payroll admin may set it', () => {
    const cash = { ...ok, reward_type: 'cash', reward_amount: 250 }
    expect(cleanHeatInput(cash, ctx)).toMatchObject({ ok: false, status: 403 })
    expect(cleanHeatInput({ ...ok, reward_type: 'gift_card' }, ctx)).toMatchObject({ ok: false, status: 403 })
    expect(cleanHeatInput(cash, { ...ctx, canSetMoney: true })).toMatchObject({ ok: true, row: { reward_amount: 250 } })
    expect(cleanHeatInput({ ...ok, reward_type: 'cash' }, { ...ctx, canSetMoney: true })).toMatchObject({ ok: false, status: 400 })
    expect(cleanHeatInput({ ...ok, reward_amount: 50 }, { ...ctx, canSetMoney: true })).toMatchObject({ ok: false, status: 400 })
  })
  it('an edit is judged on the heat it leaves: a non-payroll admin cannot change a cash heat; one-sided dates check the stored end', () => {
    const existing = { reward_type: 'cash' as const, reward_amount: 100, starts_at: '2026-12-01T05:00:00.000Z', ends_at: '2027-01-01T04:59:59.999Z' }
    expect(cleanHeatInput({ name: 'Renamed' }, { mode: 'patch', existing, canSetMoney: false, timeZone: NY })).toMatchObject({ ok: false, status: 403 })
    expect(cleanHeatInput({ reward_type: 'recognition' }, { mode: 'patch', existing, canSetMoney: true, timeZone: NY })).toMatchObject({ ok: true, row: { reward_amount: null } })
    const recog = { ...existing, reward_type: 'recognition' as const, reward_amount: null }
    expect(cleanHeatInput({ starts_at: '2027-02-01' }, { mode: 'patch', existing: recog, canSetMoney: false, timeZone: NY }).ok).toBe(false)
    expect(cleanHeatInput({ ends_at: '2026-12-20' }, { mode: 'patch', existing: recog, canSetMoney: false, timeZone: NY })).toMatchObject({ ok: true, row: { ends_at: '2026-12-21T04:59:59.999Z' } })
  })
})

describe('Reports view migration is the SQL twin of the board-door rule (not applied yet)', () => {
  const sql = readFileSync(join(process.cwd(), 'supabase/migrations/202612150020_rpt_canvass_doors_board_rule.sql'), 'utf8')
  it('pin required, CSV out, the same repeat setting and default, chained from the last counted knock, same columns', () => {
    expect(sql).toMatch(/CREATE OR REPLACE VIEW rpt_canvass_doors/)
    expect(sql).toMatch(/l\.lat IS NOT NULL\s+AND l\.lng IS NOT NULL/)
    expect(sql).toMatch(/<> 'csv_import'/)
    expect(sql).toMatch(/canvass_knock_is_door_eligible\(kn\.source, kn\.disposition\)/)
    expect(sql).toMatch(/'sisu' ->> 'doorRepeatMinutes'/)
    expect(sql).toMatch(new RegExp(`ELSE ${DOOR_REPEAT_MINUTES_DEFAULT}\\b`))
    expect(sql).toMatch(/<= 1440/)
    expect(sql).toMatch(/ORDER BY kn\.created_at, kn\.id/)
    expect(sql).toMatch(/w\.last_counted_at >= n\.repeat_window/)
    const cols = sql.slice(sql.lastIndexOf('SELECT\n  w.org_id'), sql.indexOf('FROM walk w\nLEFT JOIN'))
    expect(cols.replace(/\s+/g, ' ').trim()).toBe('SELECT w.org_id, w.id AS knock_id, w.created_at AS knocked_at, w.user_id, u.full_name AS rep, w.disposition, w.source')
  })
})

describe('sits and sales come from the reporting views (one definition)', () => {
  const sql = (f: string) => readFileSync(join(process.cwd(), 'supabase/migrations', f), 'utf8')
  it('a sit needs a recorded outcome the company counts as a sit', () => {
    const views = sql('202610220010_reporting_views.sql')
    const sits = views.slice(views.indexOf('CREATE OR REPLACE VIEW rpt_sits'))
    expect(sits).toMatch(/outcome IS NOT NULL/)
    expect(sits).toMatch(/counts_as_sit/)
  })
  it('a cancelled job voids its sale agreement, and rpt_sales counts completed agreements only (the sale comes off)', () => {
    const views = sql('202610220010_reporting_views.sql')
    const sales = views.slice(views.indexOf('CREATE OR REPLACE VIEW rpt_sales'), views.indexOf('CREATE OR REPLACE VIEW', views.indexOf('CREATE OR REPLACE VIEW rpt_sales') + 10))
    expect(sales).toMatch(/status = 'completed'/)
    const cancel = sql('202609140001_production_job_cancellation.sql')
    expect(cancel).toMatch(/SET status = 'voided'[\s\S]*agreement_type IN \('installation', 'repair'\)/)
  })
})

function boardDb() {
  return createFakeDb(
    {
      orgs: [{ id: 'org-a', settings: {}, timezone: NY }],
      users: [
        { id: 'owner', org_id: 'org-a', full_name: 'Olive Owner', role: 'owner', manager_user_id: null, show_in_reports: true, active: true },
        { id: 's1', org_id: 'org-a', full_name: 'Sam Setter', role: 'setter', manager_user_id: 'owner', show_in_reports: true, active: true },
        { id: 's2', org_id: 'org-a', full_name: 'Ann Setter', role: 'canvasser', manager_user_id: 'owner', show_in_reports: true, active: true },
        { id: 'c1', org_id: 'org-a', full_name: 'Cal Closer', role: 'sales_rep', manager_user_id: 'owner', show_in_reports: true, active: true },
        // another company's rep, managed (wrongly) by this company's owner: never on this board
        { id: 'x1', org_id: 'org-b', full_name: 'Other Co', role: 'setter', manager_user_id: 'owner', show_in_reports: true, active: true },
      ],
      leads: [{ id: 'L1', org_id: 'org-a', lat: 35.4, lng: -80.6 }, { id: 'L2', org_id: 'org-a', lat: 35.5, lng: -80.7 }],
      canvass_knocks: [],
      rpt_inspection_sets: [
        { org_id: 'org-a', appointment_id: 'a1', setter_user_id: 's1', closer_user_id: 'c1', set_at: '2026-12-14T15:00:00Z' },
        { org_id: 'org-a', appointment_id: 'a2', setter_user_id: 's2', closer_user_id: 'c1', set_at: '2026-12-15T15:00:00Z' },
        { org_id: 'org-a', appointment_id: 'a3', setter_user_id: 's2', closer_user_id: 'c1', set_at: '2026-12-15T16:00:00Z' },
        { org_id: 'org-b', appointment_id: 'b1', setter_user_id: 'x1', closer_user_id: null, set_at: '2026-12-15T16:00:00Z' },
      ],
      rpt_sits: [],
      rpt_sales: [],
      rpt_appointments: [],
    },
    { relations: { canvass_knocks: { leads: { table: 'leads', fk: 'lead_id' } } } }
  )
}

describe('rankReps (the one function)', () => {
  it('ranks this company only, counts only, and computes movement since this morning', async () => {
    const db = boardDb()
    const r = await rankReps(db.client as never, {
      orgId: 'org-a',
      viewer: { id: 'owner', role: 'owner' },
      period: { start: new Date('2026-12-13T05:00:00Z'), end: new Date('2026-12-16T05:00:00Z') },
      timeZone: NY,
      roster: 'competitors',
      now: new Date('2026-12-15T20:00:00Z'),
    })
    expect(r.scope).toBe('national')
    expect(r.setters.map((x) => [x.user_id, x.primary_metric, x.rank, x.previous_rank, x.rank_change])).toEqual([
      ['s2', 2, 1, 2, 1],
      ['s1', 1, 2, 1, -1],
    ])
    expect(r.closers.map((x) => x.user_id)).toEqual(['c1'])
    expect([...r.setters, ...r.closers].some((x) => x.user_id === 'x1' || x.user_id === 'owner')).toBe(false)
    for (const row of [...r.setters, ...r.closers]) for (const key of Object.keys(row)) expect(key).not.toMatch(/amount|revenue|pay|\$/i)
  })
})

describe('end-of-heat settle', () => {
  it('qualifies eligible reps from the board counts, records money only on a cash heat, completes the heat once', async () => {
    const db = createFakeDb(
      {
        orgs: [{ id: 'org-a', settings: {}, timezone: NY }],
        users: [
          { id: 's1', org_id: 'org-a', full_name: 'Sam', role: 'setter', manager_user_id: null, show_in_reports: true, active: true },
          { id: 's2', org_id: 'org-a', full_name: 'Ann', role: 'setter', manager_user_id: null, show_in_reports: true, active: true },
        ],
        leads: [{ id: 'L1', org_id: 'org-a', lat: 35.4, lng: -80.6 }],
        canvass_knocks: [],
        rpt_inspection_sets: [
          { org_id: 'org-a', appointment_id: 'a1', setter_user_id: 's1', closer_user_id: null, set_at: '2026-12-10T15:00:00Z' },
          { org_id: 'org-a', appointment_id: 'a2', setter_user_id: 's1', closer_user_id: null, set_at: '2026-12-11T15:00:00Z' },
          { org_id: 'org-a', appointment_id: 'a3', setter_user_id: 's2', closer_user_id: null, set_at: '2026-12-11T15:00:00Z' },
        ],
        rpt_sits: [],
        rpt_sales: [],
        rpt_appointments: [],
        spiff_programs: [
          { id: 'h-cash', org_id: 'org-a', name: 'Two sets', trigger_metric: 'inspections_set', threshold: 2, reward_type: 'cash', reward_amount: 50, reward_note: null, eligible_roles: [], starts_at: '2026-12-07T05:00:00.000Z', ends_at: '2026-12-14T04:59:59.999Z', status: 'active' },
          { id: 'h-card', org_id: 'org-a', name: 'One set', trigger_metric: 'inspections_set', threshold: 1, reward_type: 'gift_card', reward_amount: 25, reward_note: null, eligible_roles: [], starts_at: '2026-12-07T05:00:00.000Z', ends_at: '2026-12-14T04:59:59.999Z', status: 'active' },
        ],
        spiff_achievements: [],
        notifications: [],
      },
      { relations: { canvass_knocks: { leads: { table: 'leads', fk: 'lead_id' } } } }
    )
    const now = new Date('2026-12-15T12:00:00Z')
    expect(await settleEndedHeats(db.client as never, 'org-a', now)).toEqual({ settled: 2, qualified: 3 })
    const ach = (heat: string, user: string) => db.tables.spiff_achievements.find((a) => a.spiff_program_id === heat && a.user_id === user)
    expect(ach('h-cash', 's1')).toMatchObject({ qualified: true, payout_amount: 50 })
    expect(ach('h-cash', 's2')).toMatchObject({ qualified: false, current_value: 1 })
    expect(ach('h-card', 's2')).toMatchObject({ qualified: true, payout_amount: null })
    expect(db.tables.spiff_programs.every((h) => h.status === 'completed')).toBe(true)
    // a second run is a no-op
    expect(await settleEndedHeats(db.client as never, 'org-a', now)).toEqual({ settled: 0, qualified: 0 })
    expect(db.tables.notifications.filter((n) => n.type === 'sisu_heat_qualified')).toHaveLength(3)
    // Phase 2: whoever did not qualify hears the heat is over — once, from the completed flip; a winner gets one message only.
    expect(db.tables.notifications.filter((n) => n.type === 'sisu_heat_ended').map((n) => [n.recipient_user_id, n.body])).toEqual([['s2', 'Two sets is over. You finished with 1.']])
  })

  it('two settles interleaved send ONE message per winner and never move qualified_at', async () => {
    const seed = () =>
      createFakeDb(
        {
          orgs: [{ id: 'org-a', settings: {}, timezone: NY }],
          users: [{ id: 's1', org_id: 'org-a', full_name: 'Sam', role: 'setter', manager_user_id: null, show_in_reports: true, active: true }],
          leads: [],
          canvass_knocks: [],
          rpt_inspection_sets: [{ org_id: 'org-a', appointment_id: 'a1', setter_user_id: 's1', closer_user_id: null, set_at: '2026-12-10T15:00:00Z' }],
          rpt_sits: [],
          rpt_sales: [],
          rpt_appointments: [],
          spiff_programs: [
            { id: 'h1', org_id: 'org-a', name: 'One set', trigger_metric: 'inspections_set', threshold: 1, reward_type: 'recognition', reward_amount: null, reward_note: null, eligible_roles: [], starts_at: '2026-12-07T05:00:00.000Z', ends_at: '2026-12-14T04:59:59.999Z', status: 'active' },
          ],
          spiff_achievements: [],
          notifications: [],
        },
        { relations: { canvass_knocks: { leads: { table: 'leads', fk: 'lead_id' } } } }
      )
    const db = seed()
    await Promise.all([
      settleEndedHeats(db.client as never, 'org-a', new Date('2026-12-15T12:00:00Z')),
      settleEndedHeats(db.client as never, 'org-a', new Date('2026-12-15T12:00:01Z')),
    ])
    expect(db.tables.notifications).toHaveLength(1)
    expect(db.tables.spiff_achievements).toHaveLength(1)
    const firstAt = db.tables.spiff_achievements[0].qualified_at
    expect(db.tables.spiff_achievements[0].qualified).toBe(true)
    // a later writer with a stale picture (heat reopened) cannot reset or re-stamp the qualification
    db.tables.spiff_programs[0].status = 'active'
    await settleEndedHeats(db.client as never, 'org-a', new Date('2026-12-15T13:00:00Z'))
    expect(db.tables.spiff_achievements[0].qualified_at).toBe(firstAt)
    expect(db.tables.notifications).toHaveLength(1)
  })
  it('a writer holding a STALE read (not yet qualified) cannot reset the qualification or send a second message', async () => {
    const T0 = '2026-12-15T12:00:00.000Z'
    const db = createFakeDb({
      spiff_achievements: [{ id: 'x', org_id: 'org-a', spiff_program_id: 'h1', user_id: 's1', current_value: 1, qualified: true, qualified_at: T0 }],
      notifications: [],
    })
    // The progress read sees the row as it was before another writer qualified it.
    const base = db.client as any
    const stale = {
      ...base,
      from: (t: string) => {
        const q = base.from(t)
        if (t !== 'spiff_achievements') return q
        const select = q.select.bind(q)
        q.select = (cols: string) => {
          if (!cols.includes('current_value')) return select(cols)
          const chain: any = { eq: () => chain, in: async () => ({ data: [{ user_id: 's1', current_value: 0, qualified: false, qualified_at: null }], error: null }) }
          return chain
        }
        return q
      },
    }
    const heat = { id: 'h1', org_id: 'org-a', name: 'One set', trigger_metric: 'inspections_set', threshold: 1, reward_type: 'recognition', reward_amount: null, reward_note: null, eligible_roles: [], starts_at: T0, ends_at: T0, status: 'active' } as never
    await recordHeatProgress(stale as never, heat, new Map([['s1', 2]]), { nowIso: '2026-12-15T13:00:00.000Z' })
    expect(db.tables.spiff_achievements[0]).toMatchObject({ qualified: true, qualified_at: T0, current_value: 2 })
    expect(db.tables.notifications).toHaveLength(0)
  })
})
