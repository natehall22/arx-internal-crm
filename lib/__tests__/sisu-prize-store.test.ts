/** @jest-environment node */
/** The prize store: points held and returned, one request per tap, stock, adjustments, dollars, and who may manage. */
jest.mock('@/lib/push-apns', () => ({ sendPushToUserBackground: jest.fn() }))

import { sendPushToUserBackground } from '@/lib/push-apns'
import { activityRows, actOnRedemption, adjustPoints, canGetPrize, centsFrom, loadStore, loadStoreManage, nextPrize, requestRedemption, saveBudget, saveStoreItem, storeOrder } from '@/lib/sisu-store-db'
import { createFakeDb, missingRpc } from '@/lib/test-helpers/fake-db'
import { keyFor } from '@/components/sisu/store-shared'

const ORG = 'aaaaaaaa-0000-4000-8000-000000000001'
const OTHER = 'aaaaaaaa-0000-4000-8000-000000000002'
const OWNER = '11111111-0000-4000-8000-000000000001'
const ADMIN = '11111111-0000-4000-8000-000000000002'
const REP = '11111111-0000-4000-8000-000000000003'
const SETTER = '11111111-0000-4000-8000-000000000004'
const CUP = 'dddddddd-0000-4000-8000-000000000001'
const GRILL = 'dddddddd-0000-4000-8000-000000000002'
const owner = { id: OWNER, role: 'owner', active: true }
const admin = { id: ADMIN, role: 'admin', active: true }
const rep = { id: REP, role: 'sales_rep', active: true }
const setter = { id: SETTER, role: 'setter', active: true }

type Row = Record<string, unknown>
type FakeClient = { from: (t: string) => unknown; rpc: (name: string, args: Record<string, unknown>) => unknown }
const USES = ['requested', 'approved', 'handed_out']

/** The two store functions of migration 202612230100, as the database runs them (one atomic step each). */
const sqlFunctions = (id: () => string) => ({
  sisu_request_prize: (a: Row, t: Record<string, Row[]>) => {
    const it = t.sisu_store_items.find((i) => i.id === a.p_item && i.org_id === a.p_org)
    if (!it || !it.active) throw new Error('sisu_prize_gone')
    if (it.stock != null && t.sisu_prize_redemptions.filter((r) => r.org_id === a.p_org && r.item_id === a.p_item && USES.includes(String(r.status))).length >= Number(it.stock)) throw new Error('sisu_out_of_stock')
    if (a.p_request_key && t.sisu_prize_redemptions.some((r) => r.org_id === a.p_org && r.user_id === a.p_user && r.request_key === a.p_request_key)) throw Object.assign(new Error('duplicate key'), { code: '23505' })
    const row = { id: id(), org_id: a.p_org, user_id: a.p_user, item_id: a.p_item, item_name: a.p_name, points: a.p_points, status: a.p_status, requested_at: new Date().toISOString(), decided_at: a.p_status === 'approved' ? new Date().toISOString() : null, handed_out_at: null, request_key: a.p_request_key ?? null }
    t.sisu_prize_redemptions.push(row)
    return row.id
  },
  sisu_deliver_prize: (a: Row, t: Record<string, Row[]>) => {
    const r = t.sisu_prize_redemptions.find((x) => x.id === a.p_id && x.org_id === a.p_org)
    if (!r) return 'not_found'
    if (r.status !== 'approved' && r.status !== 'handed_out') return r.status
    const key = `redemption:${r.id}`
    if (Number(r.points) > 0 && !t.sisu_points_ledger.some((l) => l.org_id === a.p_org && l.source_key === key)) {
      t.sisu_points_ledger.push({ id: id(), org_id: a.p_org, user_id: r.user_id, delta: -Number(r.points), reason: `Prize: ${r.item_name}`, source: 'redemption', source_key: key, redemption_id: r.id, created_at: new Date().toISOString() })
    }
    if (r.status === 'handed_out') return 'already'
    Object.assign(r, { status: 'handed_out', handed_out_by: a.p_actor, handed_out_at: a.p_at })
    return 'delivered'
  },
})

/** `sql: false` = migration 202612230100 not applied yet: both functions answer "not found" and the app falls back. */
function world(over: Record<string, Array<Record<string, unknown>>> = {}, { sql = true }: { sql?: boolean } = {}) {
  let n = 0
  const nextId = () => `bbbbbbbb-0000-4000-8000-${String(++n).padStart(12, '0')}`
  const person = (a: { id: string; role: string }, name: string) => ({ id: a.id, role: a.role, full_name: name, org_id: ORG, active: true, is_super_admin: false, manager_user_id: null })
  return createFakeDb(
    {
      orgs: [{ id: ORG, timezone: 'America/New_York', settings: {} }],
      users: [person(owner, 'Olive Owner'), person(admin, 'Ada Admin'), person(rep, 'Rex Rep'), person(setter, 'Sid Setter')],
      custom_roles: [],
      sisu_contests: [],
      sisu_contest_entrants: [],
      sisu_store_items: [
        { id: CUP, org_id: ORG, name: 'Cup', points: 80, active: true, image_url: null, stock: null },
        { id: GRILL, org_id: ORG, name: 'Grill', points: 500, active: true, image_url: null, stock: null },
      ],
      sisu_points_ledger: [
        { id: 'l1', org_id: ORG, user_id: REP, delta: 100, reason: '1st', source: 'contest_place', source_key: 'k1', created_at: '2026-12-15T00:00:00Z' },
        { id: 'l2', org_id: ORG, user_id: SETTER, delta: 100, reason: '1st', source: 'contest_place', source_key: 'k2', created_at: '2026-12-15T00:00:00Z' },
        { id: 'l3', org_id: OTHER, user_id: REP, delta: 9000, reason: 'elsewhere', source: 'contest_place', source_key: 'k3', created_at: '2026-12-15T00:00:00Z' },
      ],
      sisu_prize_redemptions: [],
      sisu_prize_costs: [],
      sisu_audit_log: [],
      notifications: [],
      ...over,
    },
    {
      unique: { sisu_points_ledger: [['org_id', 'source_key']], sisu_prize_redemptions: [{ name: 'request_key', cols: ['org_id', 'user_id', 'request_key'] }] },
      idFactory: nextId,
      rpc: sql ? sqlFunctions(nextId) : missingRpc('sisu_request_prize', 'sisu_deliver_prize'),
    }
  )
}
const view = async (db: ReturnType<typeof world>, actor = rep) => (await loadStore(db.client, ORG, actor)) as Extract<Awaited<ReturnType<typeof loadStore>>, { available: true }>

describe('request, hold, return', () => {
  it('short of points: refused, nothing written', async () => {
    const db = world()
    expect(await requestRedemption(db.client, ORG, rep, GRILL)).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/You need 500/) })
    expect(db.tables.sisu_prize_redemptions).toHaveLength(0)
  })
  it('a request holds the points; declining returns them, and the rep sees why', async () => {
    const db = world()
    const r = (await requestRedemption(db.client, ORG, rep, CUP)) as { id: string }
    expect((await view(db)).points).toMatchObject({ balance: 100, held: 80, available: 20 })
    expect(await actOnRedemption(db.client, ORG, owner, r.id, 'decline', new Date(), 'Out until January')).toMatchObject({ ok: true })
    const after = await view(db)
    expect(after.points).toMatchObject({ balance: 100, held: 0, available: 100 })
    expect(after.mine[0]).toMatchObject({ status: 'declined', reason: 'Out until January' })
    expect(db.tables.sisu_points_ledger).toHaveLength(3)
  })
  it('a double tap (same key, at once or after) gives one request and one owner notice', async () => {
    const db = world()
    ;(sendPushToUserBackground as jest.Mock).mockClear()
    const [a, b] = await Promise.all([requestRedemption(db.client, ORG, rep, CUP, 'key-aaaa-0001'), requestRedemption(db.client, ORG, rep, CUP, 'key-aaaa-0001')])
    const c = await requestRedemption(db.client, ORG, rep, CUP, 'key-aaaa-0001')
    expect(db.tables.sisu_prize_redemptions).toHaveLength(1)
    expect(a).toMatchObject({ ok: true })
    expect(b).toMatchObject({ ok: true, id: (a as { id: string }).id })
    expect(c).toMatchObject({ ok: true, id: (a as { id: string }).id })
    expect(db.tables.notifications.filter((n) => n.type === 'sisu_prize_request').map((n) => [n.recipient_user_id, n.link_url])).toEqual([[OWNER, '/sisu/store/manage']])
  })
  it('a field role can request; the rep hears about approval and delivery', async () => {
    const db = world()
    const r = (await requestRedemption(db.client, ORG, setter, CUP)) as { ok: boolean; id: string }
    expect(r.ok).toBe(true)
    await actOnRedemption(db.client, ORG, owner, r.id, 'approve')
    await actOnRedemption(db.client, ORG, owner, r.id, 'hand_out')
    await actOnRedemption(db.client, ORG, owner, r.id, 'hand_out')
    expect(db.tables.notifications.filter((n) => n.recipient_user_id === SETTER).map((n) => n.type)).toEqual(['sisu_prize_approved', 'sisu_prize_delivered'])
    expect((await view(db, setter)).points).toMatchObject({ balance: 20, available: 20 })
  })
})

describe('stock', () => {
  it('the last one goes to one person; declining puts it back', async () => {
    const db = world()
    db.tables.sisu_store_items[0].stock = 1
    const r = (await requestRedemption(db.client, ORG, rep, CUP)) as { id: string }
    expect((await view(db)).items.find((i) => i.id === CUP)?.left).toBe(0)
    expect(await requestRedemption(db.client, ORG, setter, CUP)).toMatchObject({ ok: false, error: 'That prize is out of stock.' })
    await actOnRedemption(db.client, ORG, owner, r.id, 'decline')
    expect(await requestRedemption(db.client, ORG, setter, CUP)).toMatchObject({ ok: true })
  })
  it('"left" is stored as a total, so editing keeps what was already claimed', async () => {
    const db = world()
    await requestRedemption(db.client, ORG, rep, CUP)
    expect(await saveStoreItem(db.client, ORG, admin, { id: CUP, name: 'Cup', points: 80, left: '3' })).toMatchObject({ ok: true })
    expect(db.tables.sisu_store_items[0].stock).toBe(4)
    await saveStoreItem(db.client, ORG, admin, { id: CUP, name: 'Big cup', points: 80 })
    expect(db.tables.sisu_store_items[0]).toMatchObject({ name: 'Big cup', stock: 4 })
  })
})

describe('managing is owner / admin only', () => {
  it('a rep or setter cannot add, budget, adjust, approve or open Manage', async () => {
    const db = world()
    for (const a of [rep, setter]) {
      expect(await saveStoreItem(db.client, ORG, a, { name: 'X', points: 1 })).toMatchObject({ ok: false, status: 403 })
      expect(await saveBudget(db.client, ORG, a, '100', { money: true })).toMatchObject({ ok: false, status: 403 })
      expect(await adjustPoints(db.client, ORG, a, { userId: a.id, delta: 5, reason: 'x', requestKey: 'key-aaaa-0002' })).toMatchObject({ ok: false, status: 403 })
      expect(await loadStoreManage(db.client, ORG, a, { money: false })).toBeNull()
    }
    expect(await adjustPoints(db.client, ORG, admin, { userId: REP, delta: 5, reason: 'x', requestKey: 'key-aaaa-0003' })).toMatchObject({ ok: false, status: 403 })
  })
  it('an adjustment is one new ledger row per tap, with a reason and an audit row; never below the free points', async () => {
    const db = world()
    const body = { userId: REP, delta: -30, reason: 'Cancelled sale', requestKey: 'key-aaaa-0004' }
    expect(await adjustPoints(db.client, ORG, owner, body)).toMatchObject({ ok: true })
    expect(await adjustPoints(db.client, ORG, owner, body)).toMatchObject({ ok: true })
    expect(db.tables.sisu_points_ledger.filter((r) => r.source === 'adjustment')).toMatchObject([{ delta: -30, reason: 'Adjustment: Cancelled sale', created_by: OWNER }])
    expect(db.tables.sisu_audit_log.filter((r) => r.action === 'points.adjusted')).toHaveLength(1)
    expect(await adjustPoints(db.client, ORG, owner, { ...body, delta: -100, requestKey: 'key-aaaa-0005' })).toMatchObject({ ok: false, status: 409 })
    expect(await adjustPoints(db.client, ORG, owner, { ...body, reason: ' ', requestKey: 'key-aaaa-0006' })).toMatchObject({ ok: false, status: 400 })
  })
})

describe('dollars only for reports:financials', () => {
  it('without it: no cost or budget in the payload, and a save leaves the cost alone', async () => {
    const db = world({ sisu_prize_costs: [{ org_id: ORG, ref_id: CUP, cost_cents: 3500 }] })
    await saveStoreItem(db.client, ORG, admin, { id: CUP, name: 'Cup', points: 80, cost: '' })
    expect(db.tables.sisu_prize_costs).toHaveLength(1)
    const m = await loadStoreManage(db.client, ORG, admin, { money: false })
    expect(JSON.stringify(m)).not.toMatch(/cost_cents|budgetCents|3500/)
    expect(JSON.stringify(await view(db))).not.toMatch(/cost_cents|3500/)
  })
  it('with it: the month counts what was approved this month, at the cost when asked for', async () => {
    const db = world({ sisu_prize_costs: [{ org_id: ORG, ref_id: CUP, cost_cents: 3500 }] })
    await saveBudget(db.client, ORG, owner, '200', { money: true })
    const r = (await requestRedemption(db.client, ORG, rep, CUP)) as { id: string }
    await actOnRedemption(db.client, ORG, owner, r.id, 'approve', new Date('2026-12-20T12:00:00Z'))
    await saveStoreItem(db.client, ORG, owner, { id: CUP, name: 'Cup', points: 80, cost: '50' }, { money: true })
    const m = await loadStoreManage(db.client, ORG, owner, { money: true }, new Date('2026-12-23T12:00:00Z'))
    expect(m).toMatchObject({ budget: { budgetCents: 20000, approvedCents: 3500, month: 'December' } })
  })
  it.each([
    ['March (clocks forward)', '2027-03-20T12:00:00Z', '2027-03-01T04:59:00Z', '2027-03-01T05:01:00Z'],
    ['November (clocks back)', '2026-11-20T12:00:00Z', '2026-11-01T03:59:00Z', '2026-11-01T04:01:00Z'],
  ])('the month starts at company midnight: %s', async (_n, now, before, after) => {
    const row = (id: string, at: string) => ({ id, org_id: ORG, user_id: REP, item_id: CUP, item_name: 'Cup', points: 80, status: 'approved', requested_at: at, decided_at: at })
    const db = world({
      sisu_prize_redemptions: [row('r-before', before), row('r-after', after)],
      sisu_prize_costs: [{ org_id: ORG, ref_id: 'r-before', cost_cents: 100 }, { org_id: ORG, ref_id: 'r-after', cost_cents: 7 }],
    })
    expect(await loadStoreManage(db.client, ORG, owner, { money: true }, new Date(now))).toMatchObject({ budget: { approvedCents: 7 } })
  })
  it('reads dollar amounts strictly', () => {
    expect([centsFrom('$1,200.5'), centsFrom(''), centsFrom('-3'), centsFrom('abc')]).toEqual([120050, null, undefined, undefined])
  })
})

describe('next prize', () => {
  it('is the closest in-stock prize still out of reach', () => {
    const items = [
      { id: 'a', name: 'A', points: 100, active: true },
      { id: 'b', name: 'B', points: 200, active: true, left: 0 },
      { id: 'c', name: 'C', points: 400, active: true },
    ]
    expect(nextPrize(items, 150)).toMatchObject({ id: 'c', need: 250, pct: 37 })
    expect(nextPrize(items, 500)).toBeNull()
  })
  it("another company's points never count", async () => {
    expect((await view(world())).points.balance).toBe(100)
  })
})

/** The client, but one table's write throws (a crash / lost connection at that exact step). */
function crashOn(fake: ReturnType<typeof world>['client'], table: string, op: 'update' | 'insert') {
  const client = fake as unknown as FakeClient
  return {
    ...client,
    from: (t: string) => {
      const b = client.from(t)
      return t !== table ? b : new Proxy(b as object, { get: (target, prop) => (prop === op ? () => { throw new Error('crash') } : (target as Record<string | symbol, unknown>)[prop]) })
    },
  } as never
}

describe('review fixes (2026-12-23)', () => {
  it('ONE balance: Manage shows the same free points as the rep sees, even past 200 open requests', async () => {
    const early = (i: number) => ({ id: `r-${String(i).padStart(3, '0')}`, org_id: ORG, user_id: SETTER, item_id: CUP, item_name: 'Cup', points: 1, status: 'requested', requested_at: `2026-12-01T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z`, decided_at: null, handed_out_at: null })
    const db = world({
      sisu_points_ledger: [
        { id: 'l1', org_id: ORG, user_id: REP, delta: 100, reason: '1st', source: 'contest_place', source_key: 'k1', created_at: '2026-12-15T00:00:00Z' },
        { id: 'l2', org_id: ORG, user_id: SETTER, delta: 500, reason: '1st', source: 'contest_place', source_key: 'k2', created_at: '2026-12-15T00:00:00Z' },
      ],
      sisu_prize_redemptions: [
        ...Array.from({ length: 205 }, (_, i) => early(i)),
        { id: 'r-rep', org_id: ORG, user_id: REP, item_id: CUP, item_name: 'Cup', points: 80, status: 'approved', requested_at: '2026-12-20T00:00:00Z', decided_at: null, handed_out_at: null },
      ],
    })
    const m = (await loadStoreManage(db.client, ORG, owner, { money: false })) as { people: Array<{ id: string; balance: number; available: number }> }
    expect(m.people.find((p) => p.id === REP)).toMatchObject({ balance: 100, available: 20 })
    expect(m.people.find((p) => p.id === SETTER)).toMatchObject({ balance: 500, available: 295 })
    expect((await view(db)).points.available).toBe(20)
    expect((await view(db, setter)).points.available).toBe(295)
  })

  it.each([
    ['with the database function', true],
    ['before the migration (fallback)', false],
  ])('the last unit: two requests at once never both keep it (%s)', async (_n, sql) => {
    const db = world({}, { sql })
    db.tables.sisu_store_items[0].stock = 1
    const [a, b] = await Promise.all([requestRedemption(db.client, ORG, rep, CUP), requestRedemption(db.client, ORG, setter, CUP)])
    const kept = db.tables.sisu_prize_redemptions.filter((r) => USES.includes(String(r.status)))
    expect(kept.length).toBeLessThanOrEqual(1)
    if (sql) expect([a.ok, b.ok].sort()).toEqual([false, true])
    for (const r of [a, b]) if (!r.ok) expect(r).toMatchObject({ status: 409, error: 'Someone just took the last one.' })
  })

  it.each([
    ['with the database function', true],
    ['before the migration (fallback)', false],
  ])('the last unit goes by commit order, not requested_at (%s)', async (_n, sql) => {
    const db = world({}, { sql })
    db.tables.sisu_store_items[0].stock = 1
    // Both passed the "1 left" check; the other request commits first but carries a LATER requested_at than ours.
    const rival = { id: 'r-rival', org_id: ORG, user_id: SETTER, item_id: CUP, item_name: 'Cup', points: 80, status: 'requested', requested_at: '2026-12-02T00:00:00Z' }
    const inject = () => { if (!db.tables.sisu_prize_redemptions.some((r) => r.id === rival.id)) db.tables.sisu_prize_redemptions.push({ ...rival }) }
    const base = db.client as unknown as FakeClient
    const client = {
      ...base,
      rpc: (name: string, args: Record<string, unknown>) => { inject(); return base.rpc(name, args) },
      from: (t: string) => {
        const b = base.from(t)
        if (t !== 'sisu_prize_redemptions') return b
        return new Proxy(b as object, { get: (target, prop) => (prop === 'insert' ? (row: Row) => { inject(); return (target as unknown as { insert: (r: Row) => unknown }).insert({ ...row, requested_at: '2026-12-01T00:00:00Z' }) } : (target as Record<string | symbol, unknown>)[prop]) })
      },
    } as never
    expect(await requestRedemption(client, ORG, rep, CUP)).toMatchObject({ ok: false, status: 409, error: 'Someone just took the last one.' })
    expect(db.tables.sisu_prize_redemptions.filter((r) => USES.includes(String(r.status))).map((r) => r.id)).toEqual(['r-rival'])
  })

  it('with the database function but no request_key column yet, the request is still made (once)', async () => {
    const db = world()
    const fns = sqlFunctions(() => 'bbbbbbbb-0000-4000-8000-00000000aaaa')
    const base = db.client as unknown as FakeClient
    const client = {
      ...base,
      rpc: (name: string, args: Record<string, unknown>) =>
        name === 'sisu_request_prize' && args.p_request_key ? Promise.resolve({ data: null, error: { code: '42703', message: 'column "request_key" of relation "sisu_prize_redemptions" does not exist' } }) : name === 'sisu_request_prize' ? Promise.resolve({ data: fns.sisu_request_prize(args, db.tables), error: null }) : base.rpc(name, args),
    } as never
    expect(await requestRedemption(client, ORG, rep, CUP, 'key-aaaa-0020')).toMatchObject({ ok: true })
    expect(db.tables.sisu_prize_redemptions).toHaveLength(1)
  })

  it.each([
    ['with the database function', true],
    ['before the migration (fallback)', false],
  ])('Delivered takes the points off once, and free points never rise on the way (%s)', async (_n, sql) => {
    const db = world({}, { sql })
    const r = (await requestRedemption(db.client, ORG, rep, CUP)) as { id: string }
    await actOnRedemption(db.client, ORG, owner, r.id, 'approve')
    expect((await view(db)).points.available).toBe(20)
    await actOnRedemption(db.client, ORG, owner, r.id, 'hand_out')
    await actOnRedemption(db.client, ORG, owner, r.id, 'hand_out')
    expect(db.tables.sisu_points_ledger.filter((l) => l.source_key === `redemption:${r.id}`)).toHaveLength(1)
    expect((await view(db)).points).toMatchObject({ balance: 20, held: 0, available: 20 })
    expect(db.tables.notifications.filter((x) => x.type === 'sisu_prize_delivered')).toHaveLength(1)
  })

  it('fallback: a crash between the debit and the flip leaves the points off (never free); the next tap finishes it', async () => {
    const db = world({}, { sql: false })
    const r = (await requestRedemption(db.client, ORG, rep, CUP)) as { id: string }
    await actOnRedemption(db.client, ORG, owner, r.id, 'approve')
    await expect(actOnRedemption(crashOn(db.client, 'sisu_prize_redemptions', 'update'), ORG, owner, r.id, 'hand_out')).rejects.toThrow('crash')
    expect((await view(db)).points.available).toBeLessThanOrEqual(20)
    expect(await actOnRedemption(db.client, ORG, owner, r.id, 'hand_out')).toMatchObject({ ok: true, status: 'handed_out' })
    expect(db.tables.sisu_points_ledger.filter((l) => l.source_key === `redemption:${r.id}`)).toHaveLength(1)
    expect((await view(db)).points).toMatchObject({ balance: 20, available: 20 })
  })

  it.each([
    ['with the database function', true],
    ['before the migration (fallback)', false],
  ])('a crash at the debit never leaves the prize delivered with the points still free (%s)', async (_n, sql) => {
    const db = world({}, { sql })
    const r = (await requestRedemption(db.client, ORG, rep, CUP)) as { id: string }
    await actOnRedemption(db.client, ORG, owner, r.id, 'approve')
    await actOnRedemption(crashOn(db.client, 'sisu_points_ledger', 'insert'), ORG, owner, r.id, 'hand_out').catch(() => null)
    const row = db.tables.sisu_prize_redemptions.find((x) => x.id === r.id)!
    const debited = db.tables.sisu_points_ledger.some((l) => l.source_key === `redemption:${r.id}`)
    expect(row.status === 'handed_out').toBe(debited)
    expect((await view(db)).points.available).toBe(20)
  })

  it('fallback: a lost flip answer never gives the debit back while the request can still be delivered', async () => {
    const db = world({}, { sql: false })
    const r = (await requestRedemption(db.client, ORG, rep, CUP)) as { id: string }
    await actOnRedemption(db.client, ORG, owner, r.id, 'approve')
    const base = db.client as unknown as FakeClient
    const lossy = {
      ...base,
      from: (t: string) => {
        const b = base.from(t)
        return t !== 'sisu_prize_redemptions' ? b : new Proxy(b as object, { get: (target, prop) => (prop === 'update' ? () => ({ eq: () => ({ eq: () => ({ eq: () => ({ select: async () => ({ data: null, error: { message: 'timeout' } }) }) }) }) }) : (target as Record<string | symbol, unknown>)[prop]) })
      },
    } as never
    expect(await actOnRedemption(lossy, ORG, owner, r.id, 'hand_out')).toMatchObject({ ok: false, status: 500 })
    expect(await actOnRedemption(db.client, ORG, owner, r.id, 'hand_out')).toMatchObject({ ok: true, status: 'handed_out' })
    expect(db.tables.sisu_points_ledger.filter((l) => String(l.source_key).startsWith(`redemption:${r.id}`))).toHaveLength(1)
    expect((await view(db)).points).toMatchObject({ balance: 20, available: 20 })
  })

  it('fallback: declined after a stranded debit gives the points back, once', async () => {
    const db = world({}, { sql: false })
    const r = (await requestRedemption(db.client, ORG, rep, CUP)) as { id: string }
    await actOnRedemption(db.client, ORG, owner, r.id, 'approve')
    await expect(actOnRedemption(crashOn(db.client, 'sisu_prize_redemptions', 'update'), ORG, owner, r.id, 'hand_out')).rejects.toThrow('crash')
    expect(await actOnRedemption(db.client, ORG, owner, r.id, 'decline')).toMatchObject({ ok: true, status: 'declined' })
    expect((await view(db)).points).toMatchObject({ balance: 100, held: 0, available: 100 })
    expect(await actOnRedemption(db.client, ORG, owner, r.id, 'hand_out')).toMatchObject({ ok: false, status: 409 })
    expect((await view(db)).points.balance).toBe(100)
  })

  it('an adjustment retried with the same key but another person or amount is refused, never "updated"', async () => {
    const db = world()
    const body = { userId: REP, delta: 10, reason: 'Bonus', requestKey: 'key-aaaa-0010' }
    expect(await adjustPoints(db.client, ORG, owner, body)).toMatchObject({ ok: true })
    expect(await adjustPoints(db.client, ORG, owner, body)).toMatchObject({ ok: true })
    expect(await adjustPoints(db.client, ORG, owner, { ...body, userId: SETTER })).toMatchObject({ ok: false, status: 409 })
    expect(await adjustPoints(db.client, ORG, owner, { ...body, delta: 20 })).toMatchObject({ ok: false, status: 409 })
    expect(db.tables.sisu_points_ledger.filter((l) => l.source === 'adjustment')).toHaveLength(1)
  })

  it('the screen keeps its key only while the person, amount and reason are unchanged', () => {
    const a = keyFor(null, JSON.stringify([REP, 10, 'Bonus']))
    expect(keyFor(a, JSON.stringify([REP, 10, 'Bonus'])).key).toBe(a.key)
    expect(keyFor(a, JSON.stringify([SETTER, 10, 'Bonus'])).key).not.toBe(a.key)
    expect(keyFor(a, JSON.stringify([REP, 20, 'Bonus'])).key).not.toBe(a.key)
  })
})

describe('what the rep sees first (design pass 2026-12-23)', () => {
  it('prizes they can get come first, then by points; out of stock last; the hero offers the priciest one they can get', async () => {
    const db = world()
    db.tables.sisu_store_items.push({ id: 'dddddddd-0000-4000-8000-000000000003', org_id: ORG, name: 'Hat', points: 50, active: true, image_url: null, stock: 0 })
    const v = (await view(db)) as unknown as { items: Array<{ name: string; short: number; pct: number }>; canGet: { name: string } | null; next: { name: string } | null }
    expect(v.items.map((i) => i.name)).toEqual(['Cup', 'Grill', 'Hat'])
    expect(v.items.map((i) => i.pct)).toEqual([100, 20, 100])
    expect(v.canGet).toMatchObject({ name: 'Cup' })
    expect(v.next).toMatchObject({ name: 'Grill' })
    expect(canGetPrize([{ id: 'a', name: 'A', points: 10, active: true, left: 0 }], 100)).toBeNull()
    expect(storeOrder([{ id: 'b', name: 'B', points: 5, active: true, short: 3 }, { id: 'a', name: 'A', points: 90, active: true, short: 0 }]).map((i) => i.id)).toEqual(['a', 'b'])
  })
  it('one Activity list: requests as they stand, earned points, never a request and its own debit twice', () => {
    const req = { id: 'r1', user_id: REP, item_name: 'Cup', points: 80, status: 'handed_out' as const, requested_at: '2026-12-01T00:00:00Z', decided_at: '2026-12-02T00:00:00Z', handed_out_at: '2026-12-03T00:00:00Z' }
    const rows = activityRows([req], [
      { id: 'l1', delta: 100, reason: '1st', created_at: '2026-11-30T00:00:00Z', source: 'contest_place', redemption_id: null },
      { id: 'l2', delta: -80, reason: 'Prize: Cup', created_at: '2026-12-03T00:00:00Z', source: 'redemption', redemption_id: 'r1' },
    ])
    expect(rows.map((r) => r.id)).toEqual(['r:r1', 'l:l1'])
  })
  it('Earn points lists live contests only (not ended, not upcoming)', async () => {
    const now = new Date('2026-12-23T12:00:00Z')
    const contest = (id: string, starts: string, ends: string) => ({ id, org_id: ORG, name: id, metric: 'doors_knocked', starts_at: starts, ends_at: ends, status: 'open', parent_id: null, rewards: [{ place: 1, points: 300 }] })
    const db = world({
      sisu_contests: [contest('live', '2026-12-20T00:00:00Z', '2026-12-31T00:00:00Z'), contest('ended', '2026-12-10T00:00:00Z', '2026-12-18T00:00:00Z'), contest('soon', '2026-12-28T00:00:00Z', '2027-01-05T00:00:00Z')],
      sisu_contest_entrants: ['live', 'ended', 'soon'].map((c) => ({ org_id: ORG, contest_id: c, user_id: REP })),
    })
    const v = (await loadStore(db.client, ORG, rep, now)) as unknown as { earn: Array<{ id: string }>; earnTop: number }
    expect(v.earn.map((c) => c.id)).toEqual(['live'])
    expect(v.earnTop).toBe(300)
  })
})

describe('review lows (2026-12-23, round 3)', () => {
  it('a take-away that a request in flight overdrew is undone by one keyed row; a retry of the tap also answers "not enough"', async () => {
    const db = world()
    const base = db.client as unknown as FakeClient
    let raced = false
    const racing = {
      ...base,
      from: (t: string) => {
        const b = base.from(t)
        return t !== 'sisu_points_ledger' ? b : new Proxy(b as object, { get: (target, prop) => (prop === 'insert' ? (row: Row) => {
          // A prize request (80 held) lands between the check and this write.
          if (!raced) { raced = true; db.tables.sisu_prize_redemptions.push({ id: 'r-race', org_id: ORG, user_id: REP, item_id: CUP, item_name: 'Cup', points: 80, status: 'requested', requested_at: '2026-12-23T00:00:00Z' }) }
          return (target as unknown as { insert: (r: Row) => unknown }).insert(row)
        } : (target as Record<string | symbol, unknown>)[prop]) })
      },
    } as never
    const body = { userId: REP, delta: -30, reason: 'Cancelled sale', requestKey: 'key-aaaa-0030' }
    expect(await adjustPoints(racing, ORG, owner, body)).toMatchObject({ ok: false, status: 409 })
    expect(await adjustPoints(db.client, ORG, owner, body)).toMatchObject({ ok: false, status: 409 })
    expect(db.tables.sisu_points_ledger.filter((l) => l.source === 'adjustment').map((l) => l.delta)).toEqual([-30, 30])
    expect((await view(db)).points).toMatchObject({ balance: 100, held: 80, available: 20 })
  })
  it('the month counts every approved request, past 1000 rows', async () => {
    const rows = Array.from({ length: 1003 }, (_, i) => ({ id: `r-${i}`, org_id: ORG, user_id: REP, item_id: CUP, item_name: 'Cup', points: 80, status: 'handed_out', requested_at: '2026-12-10T12:00:00Z', decided_at: '2026-12-10T12:00:00Z' }))
    const db = world({ sisu_prize_redemptions: rows, sisu_prize_costs: rows.map((r) => ({ org_id: ORG, ref_id: r.id, cost_cents: 1 })) })
    expect(await loadStoreManage(db.client, ORG, owner, { money: true }, new Date('2026-12-23T12:00:00Z'))).toMatchObject({ budget: { approvedCents: 1003 } })
  })
})

describe('review low-med (2026-12-23, round 4)', () => {
  it('the undo write fails: the tap says so; a retry with the same key finds the take-away without its undo and undoes it', async () => {
    const db = world()
    const base = db.client as unknown as FakeClient
    let n = 0
    const flaky = {
      ...base,
      from: (t: string) => {
        const b = base.from(t)
        return t !== 'sisu_points_ledger' ? b : new Proxy(b as object, { get: (target, prop) => (prop === 'insert' ? (row: Row) => {
          n++
          // 1st write (the take-away): a request for 80 lands just before it. 2nd write (the undo): the database refuses.
          if (n === 1) db.tables.sisu_prize_redemptions.push({ id: 'r-race', org_id: ORG, user_id: REP, item_id: CUP, item_name: 'Cup', points: 80, status: 'requested', requested_at: '2026-12-23T00:00:00Z' })
          if (n === 2) return Promise.resolve({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } })
          return (target as unknown as { insert: (r: Row) => unknown }).insert(row)
        } : (target as Record<string | symbol, unknown>)[prop]) })
      },
    } as never
    const body = { userId: REP, delta: -30, reason: 'Cancelled sale', requestKey: 'key-aaaa-0040' }
    expect(await adjustPoints(flaky, ORG, owner, body)).toMatchObject({ ok: false, status: 500 })
    expect((await view(db)).points.available).toBe(-10)
    expect(await adjustPoints(db.client, ORG, owner, body)).toMatchObject({ ok: false, status: 409 })
    expect(await adjustPoints(db.client, ORG, owner, body)).toMatchObject({ ok: false, status: 409 })
    expect(db.tables.sisu_points_ledger.filter((l) => l.source === 'adjustment').map((l) => l.delta)).toEqual([-30, 30])
    expect((await view(db)).points).toMatchObject({ balance: 100, available: 20 })
  })
})

describe('design round 4 (display only)', () => {
  it('a prize with my open request says so (no second Request offered by the hero); the badge counts every request needing the owner', async () => {
    const db = world()
    const r = (await requestRedemption(db.client, ORG, rep, CUP)) as { id: string }
    db.tables.sisu_points_ledger.push({ id: 'l9', org_id: ORG, user_id: SETTER, delta: 500, reason: 'x', source: 'contest_place', source_key: 'k9', created_at: '2026-12-16T00:00:00Z' })
    const g = (await requestRedemption(db.client, ORG, setter, GRILL)) as { id: string }
    await actOnRedemption(db.client, ORG, owner, r.id, 'approve')
    const v = (await view(db)) as unknown as { items: Array<{ id: string; myOpen: string | null }>; canGet: unknown }
    expect(v.items.find((i) => i.id === CUP)?.myOpen).toBe('approved')
    expect(v.canGet).toBeNull()
    const o = (await view(db, owner)) as unknown as { waiting: number }
    const m = (await loadStoreManage(db.client, ORG, owner, { money: false })) as unknown as { toDo: number }
    expect([o.waiting, m.toDo]).toEqual([2, 2])
    expect(g.id).toBeTruthy()
  })
})
