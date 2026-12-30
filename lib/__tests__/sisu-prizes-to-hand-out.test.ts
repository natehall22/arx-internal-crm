/** @jest-environment node */
/**
 * Sisu "Prizes to hand out" (cycles removed, owner 2026-12-30): every heat win still owed by hand, listed by win with no
 * date window; cash that goes through payroll is never on it (it would be paid twice); "Handed out" once, with undo,
 * an audit row, the same people as the old payout queue, this company only.
 */
import { GET, PATCH, POST } from '@/app/api/admin/incentives/route'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = 'org-1'
let caller = { id: 'boss', role: 'sales_manager', org_id: ORG }
let signedIn = true
let db: ReturnType<typeof createFakeDb>
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => { if (!signedIn) throw new Error('Unauthorized'); return { authUser: { id: caller.id }, profile: caller } } }))
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: async () => true, orgFeatureOffResponse: async () => null }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))

const heat = (id: string, reward_type: string, over: Record<string, unknown> = {}) => ({ id, org_id: ORG, name: `Heat ${id}`, reward_type, reward_amount: 100, reward_note: null, status: 'completed', ...over })
const win = (id: string, heatId: string, over: Record<string, unknown> = {}) => ({ id, org_id: ORG, spiff_program_id: heatId, user_id: 'rep', qualified: true, qualified_at: '2026-12-10T15:00:00Z', payout_amount: null, paid_at: null, cash_on_payroll: null, sale_cancelled_at: null, ...over })

beforeEach(() => {
  caller = { id: 'boss', role: 'sales_manager', org_id: ORG }
  signedIn = true
  db = createFakeDb({
    users: [{ id: 'rep', org_id: ORG, full_name: 'Jordan Vale' }, { id: 'x', org_id: 'org-2', full_name: 'Other Person' }],
    spiff_programs: [heat('card', 'gift_card', { reward_note: 'From Sam' }), heat('cash', 'cash'), heat('hat', 'prize', { reward_note: 'Hat', reward_amount: null }), heat('clap', 'recognition', { reward_amount: null }), heat('gone', 'gift_card', { status: 'cancelled' }), { ...heat('theirs', 'gift_card'), org_id: 'org-2' }],
    spiff_achievements: [
      win('card-old', 'card', { qualified_at: '2025-01-02T15:00:00Z' }),
      // 11:30 pm on Dec 27 in New York
      win('cash-hand', 'cash', { qualified_at: '2026-12-28T04:30:00Z', payout_amount: '40', cash_on_payroll: false }),
      win('cash-payroll', 'cash', { payout_amount: 40, cash_on_payroll: true }),
      win('hat-win', 'hat'),
      win('clap-win', 'clap'),
      win('cancelled-heat', 'gone', { sale_cancelled_at: '2026-12-20T00:00:00Z' }),
      win('not-yet', 'card', { qualified: false, qualified_at: null }),
      { ...win('their-win', 'theirs'), org_id: 'org-2', user_id: 'x' },
    ],
    sisu_audit_log: [],
  })
})

const list = async (view = '') => {
  const res = await GET({ url: `https://x.test/api/admin/incentives?resource=prizes${view}` } as never)
  return { status: res.status, body: await res.json() }
}
const ids = async (view = '') => (await list(view)).body.wins.map((w: { id: string }) => w.id)
const tap = async (id: string, handed_out: unknown = true) => {
  const res = await PATCH({ json: async () => ({ resource: 'heat_win', id, handed_out }) } as never)
  return { status: res.status, body: await res.json() }
}
const row = (id: string) => db.tables.spiff_achievements.find((a) => a.id === id)!
const audits = () => db.tables.sisu_audit_log.map((a) => `${a.action} ${a.subject_id} by ${a.actor_user_id} in ${a.org_id}`)

describe('the list', () => {
  it('holds every gift card and hand-paid cash win, newest first, however old; never payroll cash, prizes, shout-outs or another company', async () => {
    expect(await ids()).toEqual(['cash-hand', 'cancelled-heat', 'card-old'])
  })
  it('says who, what, which heat and the company day it was won', async () => {
    const [cash, gone, card] = (await list()).body.wins
    expect(cash).toMatchObject({ who: 'Jordan Vale', what: '$40 Cash', heat: 'Heat cash', won_on: '2026-12-27', note: null })
    expect(card).toMatchObject({ what: 'Gift card · $100', detail: 'From Sam', won_on: '2025-01-02' })
    expect(gone.note).toBe('This heat was cancelled. A sale behind this win was cancelled.')
  })
  it('a cash win keeps its amount when the heat is changed afterwards', async () => {
    db.tables.spiff_programs.find((h) => h.id === 'cash')!.reward_type = 'recognition'
    db.tables.spiff_programs.find((h) => h.id === 'cash')!.reward_amount = null
    expect((await list()).body.wins[0]).toMatchObject({ id: 'cash-hand', what: '$40 Cash' })
  })
})

describe('Handed out', () => {
  it('moves the win to the history once, with one audit row, even on a double tap', async () => {
    const both = await Promise.all([tap('card-old'), tap('card-old')])
    expect(both.map((r) => r.status)).toEqual([200, 200])
    const at = row('card-old').paid_at
    expect(at).toBeTruthy()
    expect((await tap('card-old')).status).toBe(200)
    expect(row('card-old').paid_at).toBe(at)
    expect(audits()).toEqual([`heat_win.handed_out card-old by boss in ${ORG}`])
    expect(await ids()).toEqual(['cash-hand', 'cancelled-heat'])
    const history = (await list('&view=handed_out')).body.wins
    expect(history.map((w: { id: string }) => w.id)).toEqual(['card-old'])
    expect(history[0].handed_out_on).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
  it('undo puts it back, once', async () => {
    await tap('card-old')
    await tap('card-old', false)
    await tap('card-old', false)
    expect(row('card-old').paid_at).toBeNull()
    expect(await ids()).toContain('card-old')
    expect(audits().map((a) => a.split(' ')[0])).toEqual(['heat_win.handed_out', 'heat_win.handed_out_undone'])
  })
  it('refuses payroll cash, item prizes, a win not reached and another company\'s win', async () => {
    for (const id of ['cash-payroll', 'hat-win', 'clap-win', 'not-yet']) expect([id, (await tap(id)).status]).toEqual([id, 409])
    expect((await tap('their-win')).status).toBe(404)
    for (const id of ['cash-payroll', 'hat-win', 'clap-win', 'not-yet', 'their-win']) expect(row(id).paid_at).toBeNull()
    expect(audits()).toEqual([])
  })
  it('needs a plain yes or no', async () => {
    expect((await tap('card-old', 'yes')).status).toBe(400)
    expect(row('card-old').paid_at).toBeNull()
  })
})

describe('who may', () => {
  it('the same people as the old payout queue: a rep or a setter sees and changes nothing', async () => {
    for (const role of ['sales_rep', 'setter', 'field_tech']) {
      caller = { id: 'rep', role, org_id: ORG }
      expect((await list()).status).toBe(403)
      expect((await tap('card-old')).status).toBe(403)
    }
    signedIn = false
    expect((await list()).status).toBe(401)
    expect(row('card-old').paid_at).toBeNull()
  })
})

describe('cycles are gone', () => {
  it('no cycle is read or written', async () => {
    expect((await list()).status).toBe(200)
    const all = await (await GET({ url: 'https://x.test/api/admin/incentives' } as never)).json()
    expect(all).not.toHaveProperty('cycles')
    const made = await POST({ json: async () => ({ resource: 'incentive_cycle', label: 'x' }) } as never)
    expect(made.status).toBe(400)
    expect(db.tables.incentive_cycles).toBeUndefined()
  })
})
