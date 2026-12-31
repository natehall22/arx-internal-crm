/** @jest-environment node */
/**
 * Sisu photos (Nathan, 2026-12-31): the person's and the prize's one photo. The real routes with the real sign-in (cookie and Bearer),
 * two companies in one database, and a storage stand-in that remembers every file.
 */
import { NextRequest } from 'next/server'
import sharp from 'sharp'

import { createFakeDb } from '@/lib/test-helpers/fake-db'

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service'
delete process.env.DEPLOYMENT_ORG_ID
delete process.env.APP_BASE_DOMAIN

const A = 'aaaaaaaa-0000-4000-8000-00000000000a'
const B = 'bbbbbbbb-0000-4000-8000-00000000000b'
const id = (n: number) => `11111111-0000-4000-8000-${String(n).padStart(12, '0')}`
const [OWNER_A, REP_A, REP2_A, GONE_A, OWNER_B, REP_B, CUP_A, CUP_B, CONTEST_A, CONTEST_B, SUB_A] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(id)
/** An id with letters in it, as a real one: the iPhone writes it in capitals. */
const LETTERS = 'abcdef12-0000-4000-8000-0000000000ab'

const mockWorld = { db: null as unknown as ReturnType<typeof createFakeDb>, files: new Map<string, Buffer>(), headers: new Headers(), cookies: [] as Array<{ name: string; value: string }>, missing: false, onUpload: null as null | (() => void), attempts: [] as string[], full: false, read: [] as string[] }
/** Before the migration: any read or write that names a photo column answers as Postgres does. */
const mockBefore = (client: { from: (t: string) => Record<string, unknown> }) => ({
  ...client,
  from: (t: string) => {
    const q = client.from(t)
    const col = t === 'users' ? 'sisu_photo_path' : t === 'sisu_store_items' ? 'photo_path' : null
    const bad = () => {
      const chain: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '42703', message: `column ${t}.${col} does not exist` } }).then(ok) }
      for (const m of ['eq', 'in', 'is', 'order', 'select', 'limit', 'maybeSingle', 'range']) chain[m] = () => chain
      return chain
    }
    return { ...q, select: (c = '*', o?: unknown) => (col && String(c).includes(col) ? bad() : (q.select as (c: string, o: unknown) => unknown)(c, o)), update: (v: object) => (col && col in v ? bad() : (q.update as (v: object) => unknown)(v)) }
  },
})
jest.mock('next/headers', () => ({
  headers: () => mockWorld.headers,
  cookies: () => ({ get: (n: string) => mockWorld.cookies.find((c) => c.name === n), getAll: () => mockWorld.cookies, has: () => false, set: () => undefined, delete: () => undefined }),
}))
jest.mock('react', () => ({ ...jest.requireActual('react'), cache: (fn: unknown) => fn }))
jest.mock('@/lib/push-apns', () => ({ sendPushToUserBackground: jest.fn() }))
jest.mock('@supabase/supabase-js', () => ({
  createClient: () => {
    const w = mockWorld
    const client = (w.missing ? mockBefore(w.db.client as never) : w.db.client) as { from: unknown; rpc: unknown }
    const users = () => w.db.tables.users
    return {
      from: (t: string) => { w.read.push(t); return (client.from as (t: string) => unknown)(t) },
      rpc: async (_n: string, a: { p_key?: string }) => { if (a.p_key) w.attempts.push(a.p_key); return { data: !w.full, error: null } },
      auth: { getUser: async (t?: string) => { const u = users().find((x) => `token-${x.id}` === t); return { data: { user: u ? { id: u.id, email: 'x@y.z', user_metadata: {}, app_metadata: {} } : null }, error: u ? null : { message: 'invalid' } } } },
      storage: {
        from: (b: string) => ({
          upload: async (p: string, bytes: Buffer, o: { contentType: string }) => { if (o.contentType !== 'image/jpeg') return { error: { message: 'type' } }; w.files.set(`${b}/${p}`, bytes); w.onUpload?.(); return { data: { path: p }, error: null } },
          download: async (p: string) => { const f = w.files.get(`${b}/${p}`); return f ? { data: new Blob([new Uint8Array(f)]), error: null } : { data: null, error: { message: 'Object not found' } } },
          remove: async (ps: string[]) => { ps.forEach((p) => w.files.delete(`${b}/${p}`)); return { data: [], error: null } },
          getPublicUrl: () => { throw new Error('a private photo never has a public URL') },
          createSignedUrl: () => { throw new Error('a private photo never has a signed URL') },
        }),
      },
    }
  },
}))

import * as person from '@/app/api/sisu/people/[id]/photo/route'
import * as prize from '@/app/api/sisu/store/items/[id]/image/route'
import { POST as leaderboard } from '@/app/api/sisu/leaderboard/route'
import { GET as incentives } from '@/app/api/sisu/incentives/route'
import { GET as badges } from '@/app/api/sisu/badges/route'
import { GET as contest } from '@/app/api/sisu/contests/[id]/route'
import { GET as store } from '@/app/api/sisu/store/route'
import { SUB_LOGIN_ROLE } from '@/lib/role-presets'
import { cleanPicture, HEIC_NOT_READ, loadPersonPhotos } from '@/lib/entity-photo'

type Handler = (req: NextRequest, ctx: { params: { id: string } }) => Promise<Response>
type As = { who: string | null; by?: 'cookie' | 'bearer' }

const user = (uid: string, org: string, role: string, name: string, over = {}) => ({ id: uid, org_id: org, role, full_name: name, active: true, show_in_reports: true, manager_user_id: null, custom_role_id: null, is_super_admin: false, sisu_photo_path: null, ...over })
beforeEach(() => {
  mockWorld.files.clear()
  mockWorld.missing = false
  mockWorld.onUpload = null
  mockWorld.full = false
  mockWorld.attempts = []
  const org = (o: string) => ({ id: o, name: o, timezone: 'America/New_York', settings: {}, updated_at: 'x' })
  const cup = (i: string, o: string) => ({ id: i, org_id: o, name: 'Cup', points: 80, active: true, image_url: null, photo_path: null, stock: null })
  const race = (i: string, o: string) => ({ id: i, org_id: o, name: 'Blitz', format: 'blitz', metric: 'doors', starts_at: '2026-12-01T00:00:00Z', ends_at: '2026-12-01T05:00:00Z', status: 'settled', placed_at: '2026-12-01T06:00:00Z', rewards: [], parent_id: null, created_by: null })
  mockWorld.db = createFakeDb({
    orgs: [org(A), org(B)],
    users: [user(OWNER_A, A, 'owner', 'Olive'), user(REP_A, A, 'sales_rep', 'Rex'), user(REP2_A, A, 'setter', 'Sid'), user(GONE_A, A, 'setter', 'Gone', { active: false }), user(SUB_A, A, SUB_LOGIN_ROLE, 'Subby'), user(LETTERS, A, 'operations', 'Lee'), user(OWNER_B, B, 'owner', 'Boss'), user(REP_B, B, 'sales_rep', 'Bea')],
    sisu_store_items: [cup(CUP_A, A), cup(CUP_B, B), { ...cup(LETTERS, A), points: 9000 }],
    sisu_contests: [race(CONTEST_A, A), race(CONTEST_B, B)],
    sisu_contest_entrants: [{ id: 'e1', org_id: A, contest_id: CONTEST_A, user_id: REP_A, rank: 1, value: 3, place: 1 }, { id: 'e2', org_id: A, contest_id: CONTEST_A, user_id: REP2_A, rank: 2, value: 1, place: null }],
    sisu_points_ledger: [], sisu_prize_redemptions: [], sisu_audit_log: [], custom_roles: [], user_badges: [],
  })
})

const call = async (h: unknown, as: As, target = 'x', init: { method?: string; body?: BodyInit; url?: string } = {}) => {
  const token = as.who ? `token-${as.who}` : null
  mockWorld.headers = new Headers(token && as.by !== 'cookie' ? { authorization: `Bearer ${token}` } : {})
  mockWorld.cookies = token && as.by === 'cookie' ? [{ name: 'sb-proj-auth-token', value: encodeURIComponent(JSON.stringify({ access_token: token })) }] : []
  return (h as Handler)(new NextRequest(init.url ?? 'https://app.test/x', { method: init.method ?? 'GET', body: init.body }), { params: { id: target } })
}
const jpeg = (w = 1200, h = 900) => sharp({ create: { width: w, height: h, channels: 3, background: '#a33' } }).jpeg().toBuffer()
const form = (bytes: Buffer, type = 'image/jpeg', name = 'p.jpg') => { const f = new FormData(); f.set('file', new File([new Uint8Array(bytes)], name, { type })); return f }
const post = async (h: unknown, as: As, target: string, bytes?: Buffer, type?: string) => call(h, as, target, { method: 'POST', body: form(bytes ?? (await jpeg()), type) })
const row = (t: string, i: string) => mockWorld.db.tables[t].find((r) => r.id === i) as Record<string, unknown>
const files = () => Array.from(mockWorld.files.keys())
const board = (as: As) => call(leaderboard, as, 'x', { method: 'POST', url: 'https://app.test/api/sisu/leaderboard?scope=national' })

describe('a person’s photo', () => {
  it('a rep adds, sees, replaces and removes their own; each change deletes the old file and leaves an audit row', async () => {
    const me = { who: REP_A }
    const first = await (await post(person.POST, me, 'me')).json()
    expect(first.photo_url).toMatch(new RegExp(`^/api/sisu/people/${REP_A}/photo\\?v=[a-z0-9]+$`))
    expect(files()).toEqual([`sisu-photos/${row('users', REP_A).sisu_photo_path}`])
    const seen = await call(person.GET, { who: REP2_A, by: 'cookie' }, REP_A, { url: `https://app.test${first.photo_url}` })
    expect([seen.status, seen.headers.get('content-type'), seen.headers.get('cache-control')]).toEqual([200, 'image/jpeg', 'private, max-age=86400'])
    expect((await sharp(Buffer.from(await seen.arrayBuffer())).metadata()).width).toBe(512)
    const second = await (await post(person.POST, { ...me, by: 'cookie' }, REP_A)).json()
    expect(second.photo_url).not.toBe(first.photo_url)
    expect(files()).toEqual([`sisu-photos/${row('users', REP_A).sisu_photo_path}`])
    expect(await (await call(person.DELETE, me, 'me', { method: 'DELETE' })).json()).toEqual({ photo_url: null })
    expect(files()).toEqual([])
    expect((await call(person.GET, me, 'me')).status).toBe(404)
    expect((await call(person.DELETE, me, 'me', { method: 'DELETE' })).status).toBe(200) // twice is fine
    expect(mockWorld.db.tables.sisu_audit_log.map((r) => [r.action, r.actor_user_id, r.subject_id]).slice(0, 3)).toEqual([['person.photo_set', REP_A, REP_A], ['person.photo_set', REP_A, REP_A], ['person.photo_removed', REP_A, REP_A]])
  })

  it('a rep cannot change anybody else’s; an owner can for everyone in the company, active or not', async () => {
    for (const other of [REP2_A, OWNER_A, REP_B]) {
      expect((await post(person.POST, { who: REP_A }, other)).status).toBe(403)
      expect((await call(person.DELETE, { who: REP_A }, other, { method: 'DELETE' })).status).toBe(403)
    }
    expect(files()).toEqual([])
    for (const p of [REP_A, GONE_A]) expect((await post(person.POST, { who: OWNER_A }, p)).status).toBe(200)
    expect(files()).toHaveLength(2)
    expect((await post(person.POST, { who: GONE_A }, 'me')).status).toBe(401) // deactivated: not signed in
  })
})

describe('one company never reaches another’s', () => {
  it.each(['bearer', 'cookie'] as const)('read, set, remove and list, by %s', async (by) => {
    await post(person.POST, { who: REP_A }, 'me')
    await post(prize.POST, { who: OWNER_A }, CUP_A)
    const before = files()
    const boss = { who: OWNER_B, by }
    for (const [mod, target] of [[person, REP_A], [prize, CUP_A]] as const) {
      expect((await call(mod.GET, boss, target)).status).toBe(404)
      expect((await post(mod.POST, boss, target)).status).toBe(404)
      expect((await call(mod.DELETE, boss, target, { method: 'DELETE' })).status).toBe(404)
    }
    expect(files()).toEqual(before)
    expect((await call(contest, boss, CONTEST_A)).status).toBe(404)
    const seen = JSON.stringify([await (await board(boss)).json(), await (await call(store, boss)).json(), await (await call(incentives, boss)).json(), await (await call(contest, boss, CONTEST_B)).json()])
    for (const secret of [REP_A, CUP_A, A]) expect(seen).not.toContain(secret)
    expect((await loadPersonPhotos(mockWorld.db.client, B, [REP_A])).size).toBe(0)
  })

  it('a path written onto a row by hand never opens or deletes another row’s file', async () => {
    await post(person.POST, { who: REP_A }, 'me')
    const theirs = row('users', REP_A).sisu_photo_path
    row('users', REP_B).sisu_photo_path = theirs
    row('users', REP2_A).sisu_photo_path = theirs
    expect((await call(person.GET, { who: REP_B }, 'me')).status).toBe(404)
    expect((await call(person.GET, { who: REP2_A }, 'me')).status).toBe(404)
    await call(person.DELETE, { who: REP_B }, 'me', { method: 'DELETE' })
    expect(files()).toEqual([`sisu-photos/${theirs}`])
  })

  it('signed out: 401 everywhere, nothing stored', async () => {
    const out = { who: null }
    for (const [mod, target] of [[person, REP_A], [person, 'me'], [prize, CUP_A]] as const) {
      for (const r of [await call(mod.GET, out, target), await post(mod.POST, out, target), await call(mod.DELETE, out, target, { method: 'DELETE' })]) expect(r.status).toBe(401)
    }
    for (const r of [await board(out), await call(store, out), await call(incentives, out), await call(contest, out, CONTEST_A)]) expect(r.status).toBe(401)
    expect(files()).toEqual([])
  })
})

describe('where the photo is sent', () => {
  it('leaderboard, contest standings, own profile and the store carry an app address; nothing carries a storage address or path', async () => {
    await post(person.POST, { who: REP_A }, 'me')
    await post(prize.POST, { who: OWNER_A }, CUP_A)
    const url = expect.stringMatching(new RegExp(`^/api/sisu/people/${REP_A}/photo\\?v=`))
    const lb = await (await board({ who: REP_A })).json()
    expect(lb.closers).toEqual([expect.objectContaining({ user_id: REP_A, photo_url: url })])
    expect(lb.setters).toEqual([expect.objectContaining({ user_id: REP2_A, photo_url: null })])
    const c = await (await call(contest, { who: REP_A }, CONTEST_A)).json()
    expect(c.board.rows.map((r: { userId: string; photoUrl: unknown }) => [r.userId, r.photoUrl])).toEqual([[REP_A, url], [REP2_A, null]])
    const mine = await (await call(incentives, { who: REP_A })).json()
    expect(mine.photo_url).toEqual(url)
    const s = await (await call(store, { who: REP_A })).json()
    expect(s.items[0].image_url).toMatch(new RegExp(`^/api/sisu/store/items/${CUP_A}/image\\?v=`))
    expect(s.next.image_url).toBe(s.items[0].image_url)
    expect(JSON.stringify([lb, c, mine, s])).not.toMatch(/supabase|storage\/v1|sisu-photos|photo_path|token=/)
  })

  it('no photo: every answer has the keys it had, plus the new one as null', async () => {
    const lb = await (await board({ who: REP_A })).json()
    expect(Object.keys(lb.closers[0]).sort()).toEqual(['appointments_sat', 'appointments_set', 'badge_count', 'contacts', 'doors_knocked', 'full_name', 'photo_url', 'previous_rank', 'primary_metric', 'primary_metric_previous', 'rank', 'rank_change', 'role', 'sales', 'user_id'])
    expect(lb).not.toHaveProperty('all')
    expect((await (await call(incentives, { who: REP_A })).json()).photo_url).toBeNull()
    expect((await (await call(store, { who: REP_A })).json()).items[0]).toMatchObject({ id: CUP_A, name: 'Cup', points: 80, active: true, image_url: null })
  })

  it('before the migration: same answers with no photo, and an upload says so (503)', async () => {
    mockWorld.missing = true
    expect((await (await board({ who: REP_A })).json()).closers[0]).toMatchObject({ user_id: REP_A, photo_url: null })
    expect((await (await call(store, { who: REP_A })).json()).items).toHaveLength(2)
    expect((await (await call(contest, { who: REP_A }, CONTEST_A)).json()).board.rows).toHaveLength(2)
    expect((await call(incentives, { who: REP_A })).status).toBe(200)
    expect((await call(person.GET, { who: REP_A }, 'me')).status).toBe(404)
    expect((await post(person.POST, { who: REP_A }, 'me')).status).toBe(503)
    expect((await post(prize.POST, { who: OWNER_A }, CUP_A)).status).toBe(503)
    expect(files()).toEqual([])
  })
})

describe('a prize’s photo', () => {
  it('only an owner or admin changes it; a rep sees it; replace and remove delete the old file', async () => {
    expect((await post(prize.POST, { who: REP_A }, CUP_A)).status).toBe(403)
    const made = await (await post(prize.POST, { who: OWNER_A }, CUP_A, await jpeg(3000, 1500))).json()
    expect(made.image_url).toMatch(/^\/api\/sisu\/store\/items\//)
    const seen = await call(prize.GET, { who: REP_A }, CUP_A)
    expect(await sharp(Buffer.from(await seen.arrayBuffer())).metadata()).toMatchObject({ width: 960, height: 480 })
    await post(prize.POST, { who: OWNER_A }, CUP_A)
    expect(files()).toHaveLength(1)
    expect((await call(prize.DELETE, { who: REP_A }, CUP_A, { method: 'DELETE' })).status).toBe(403)
    expect(await (await call(prize.DELETE, { who: OWNER_A }, CUP_A, { method: 'DELETE' })).json()).toEqual({ image_url: null })
    expect(files()).toEqual([])
  })

  it.each(['replace', 'remove'])('a photo saved in the old public place still shows, and %s takes its file away', async (how) => {
    const old = `${A}/prize-${CUP_A}-17.jpg`
    const url = `https://proj.supabase.co/storage/v1/object/public/pricebook-item-images/${old}`
    mockWorld.files.set(`pricebook-item-images/${old}`, Buffer.from('x'))
    row('sisu_store_items', CUP_A).image_url = url
    expect((await (await call(store, { who: REP_A })).json()).items[0].image_url).toBe(url)
    const r = how === 'replace' ? await post(prize.POST, { who: OWNER_A }, CUP_A) : await call(prize.DELETE, { who: OWNER_A }, CUP_A, { method: 'DELETE' })
    expect(r.status).toBe(200)
    expect(row('sisu_store_items', CUP_A).image_url).toBeNull()
    expect(files().filter((f) => f.startsWith('pricebook'))).toEqual([])
    expect(files()).toHaveLength(how === 'replace' ? 1 : 0)
  })
})

describe('review 2026-12-31', () => {
  it('a browser may keep a picture only at the address that names it: not `me`, no v, or an old v', async () => {
    const a = (await (await post(person.POST, { who: REP_A }, 'me')).json()).photo_url as string
    const b = (await (await post(prize.POST, { who: OWNER_A }, CUP_A)).json()).image_url as string
    const keep = async (h: unknown, target: string, url: string) => (await call(h, { who: REP_A }, target, { url: `https://app.test${url}` })).headers.get('cache-control')
    const v = a.split('?')[1]
    expect([await keep(person.GET, REP_A, a), await keep(prize.GET, CUP_A, b)]).toEqual(Array(2).fill('private, max-age=86400'))
    expect([await keep(person.GET, 'me', `/x?${v}`), await keep(person.GET, 'me', '/x'), await keep(person.GET, REP_A, '/x'), await keep(prize.GET, CUP_A, '/x')]).toEqual(Array(4).fill('private, no-store'))
    await post(person.POST, { who: REP_A }, 'me')
    expect(await keep(person.GET, REP_A, a)).toBe('private, no-store')
  })

  it('a subcontractor’s own login opens and sets nothing: photos, prizes, leaderboard, contests, store', async () => {
    await post(person.POST, { who: REP_A }, 'me')
    await post(prize.POST, { who: OWNER_A }, CUP_A)
    const before = files()
    for (const by of ['bearer', 'cookie'] as const) {
      const sub = { who: SUB_A, by }
      const all = [await call(person.GET, sub, REP_A), await call(person.GET, sub, 'me'), await post(person.POST, sub, 'me'), await call(person.DELETE, sub, 'me', { method: 'DELETE' }), await call(prize.GET, sub, CUP_A), await post(prize.POST, sub, CUP_A), await board(sub), await call(badges, sub, 'x', { url: `https://app.test/api/sisu/badges?userId=${REP_A}` }), await call(contest, sub, CONTEST_A), await call(store, sub)]
      expect(all.map((r) => r.status)).toEqual(all.map(() => 403))
      for (const r of all) expect(await r.text()).not.toMatch(/Rex|Sid|\/api\/sisu/)
    }
    expect(files()).toEqual(before)
    row('users', SUB_A).is_super_admin = true // the owner of the product with that role is not a sub-only login
    expect((await call(person.GET, { who: SUB_A }, REP_A)).status).toBe(200)
  })

  it('ids in capitals (the iPhone) work for GET, POST and DELETE, your own included', async () => {
    const up = LETTERS.toUpperCase()
    for (const [mod, table, who] of [[person, 'users', LETTERS], [prize, 'sisu_store_items', OWNER_A]] as const) {
      expect((await post(mod.POST, { who }, up)).status).toBe(200)
      expect((await call(mod.GET, { who: REP_A }, up)).status).toBe(200)
      expect((await call(mod.DELETE, { who }, up, { method: 'DELETE' })).status).toBe(200)
      expect(row(table, LETTERS)).toMatchObject(table === 'users' ? { sisu_photo_path: null } : { photo_path: null })
    }
    expect(files()).toEqual([])
    expect(new Set(mockWorld.db.tables.sisu_audit_log.map((r) => r.subject_id))).toEqual(new Set([LETTERS]))
  })

  it('too many uploads by one person: 429 with nothing stored; removing and looking are not counted', async () => {
    await post(person.POST, { who: REP_A }, 'me')
    expect(mockWorld.attempts).toEqual([`sisu-photo:${REP_A}`])
    expect((await post(person.POST, { who: REP_A }, REP2_A)).status).toBe(403) // refused before it counts
    mockWorld.full = true
    const before = files()
    const no = await post(person.POST, { who: REP_A }, 'me')
    expect([no.status, no.headers.get('retry-after')]).toEqual([429, '600'])
    expect((await post(prize.POST, { who: OWNER_A }, CUP_A)).status).toBe(429)
    expect(files()).toEqual(before)
    expect((await call(person.GET, { who: REP_A }, 'me')).status).toBe(200)
    expect((await call(person.DELETE, { who: REP_A }, 'me', { method: 'DELETE' })).status).toBe(200)
    expect(mockWorld.attempts).toHaveLength(3)
  })

  it('removing a photo that is not there leaves no audit row; loading a picture does not ask about contests', async () => {
    await call(person.DELETE, { who: REP_A }, 'me', { method: 'DELETE' })
    await call(prize.DELETE, { who: OWNER_A }, CUP_A, { method: 'DELETE' })
    expect(mockWorld.db.tables.sisu_audit_log).toEqual([])
    mockWorld.read = []
    await call(person.GET, { who: REP_A }, 'me')
    await call(prize.GET, { who: REP_A }, CUP_A)
    expect(mockWorld.read).not.toContain('sisu_contests')
  })

  it('pictures are drawn one at a time, and one bad file does not stop the next', async () => {
    const done: string[] = []
    const big = await jpeg(4000, 3000)
    await Promise.all([
      cleanPicture(big, { edge: 512, square: true }).then(() => done.push('big')),
      cleanPicture((await jpeg()).subarray(0, 300), { edge: 512, square: true }).then((r) => done.push('error' in r ? 'broken' : '?')),
      cleanPicture(await jpeg(20, 20), { edge: 512, square: true }).then((r) => done.push('jpeg' in r ? 'tiny' : '?')),
    ])
    expect(done).toEqual(['big', 'broken', 'tiny'])
  })
})

describe('points_in_use (own Sisu profile)', () => {
  it('false until the company has points; another company’s points do not count; the badges of a colleague still load for staff', async () => {
    const used = async (who: string) => (await (await call(incentives, { who })).json()).points_in_use
    mockWorld.db.tables.sisu_points_ledger.push({ id: 'l1', org_id: B, user_id: REP_B, delta: 5, source: 'contest_place' })
    expect([await used(REP_A), await used(REP_B)]).toEqual([false, true])
    expect((await call(badges, { who: REP2_A }, 'x', { url: `https://app.test/api/sisu/badges?userId=${REP_A}` })).status).toBe(200)
  })
})

describe('two at once', () => {
  it('the one that lost deletes only its own new file', async () => {
    const winner = `${A}/people/${REP_A}-winner.jpg`
    mockWorld.onUpload = () => { mockWorld.files.set(`sisu-photos/${winner}`, Buffer.from('w')); row('users', REP_A).sisu_photo_path = winner }
    expect((await post(person.POST, { who: REP_A }, 'me')).status).toBe(409)
    expect(files()).toEqual([`sisu-photos/${winner}`])
  })
})

describe('the picture itself', () => {
  const person512 = { edge: 512, square: true }
  it('GPS and every other tag are gone, it is upright, square and small', async () => {
    const src = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#fff' } })
      .composite([{ input: { create: { width: 1600, height: 600, channels: 3, background: '#00f' } }, top: 0, left: 0 }]) // blue on top as stored
      .withExif({ IFD0: { Make: 'Apple' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '35/1 24/1 0/1' } })
      .withMetadata({ orientation: 6 }) // turn right to see it upright: the blue goes to the right
      .jpeg()
      .toBuffer()
    expect((await sharp(src).metadata()).exif).toBeDefined()
    const out = await cleanPicture(src, person512)
    if (!('jpeg' in out)) throw new Error(out.error)
    const m = await sharp(out.jpeg).metadata()
    expect(m).toMatchObject({ format: 'jpeg', width: 512, height: 512 })
    expect([m.exif, m.xmp, m.iptc, m.icc, m.orientation]).toEqual([undefined, undefined, undefined, undefined, undefined])
    expect(out.jpeg.toString('latin1')).not.toMatch(/Exif|Apple|GPS/)
    expect(out.jpeg.length).toBeLessThan(150_000)
    const px = async (left: number) => Array.from(await sharp(out.jpeg).extract({ left, top: 256, width: 1, height: 1 }).raw().toBuffer())
    expect((await px(480))[0]).toBeLessThan(60)
    expect((await px(30))[0]).toBeGreaterThan(200)
  })
  it('see-through becomes white, PNG and WebP become JPEG', async () => {
    const clear = sharp({ create: { width: 50, height: 50, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    for (const src of [await clear.clone().png().toBuffer(), await clear.clone().webp().toBuffer()]) {
      const out = await cleanPicture(src, { edge: 960, square: false })
      if (!('jpeg' in out)) throw new Error(out.error)
      expect((await sharp(out.jpeg).raw().toBuffer())[0]).toBe(255)
    }
  })
  it('refuses an iPhone HEIC with a clear message, whatever type it claims', async () => {
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(40)])
    const r = await post(person.POST, { who: REP_A }, 'me', heic, 'image/jpeg')
    expect([r.status, (await r.json()).error]).toEqual([400, HEIC_NOT_READ])
  })
  it('30 megapixels: fine as a JPEG, "too large" as PNG, GIF or WebP', async () => {
    const wide = () => sharp({ create: { width: 6000, height: 5000, channels: 3, background: '#000' } })
    expect(await cleanPicture(await wide().jpeg().toBuffer(), person512)).toHaveProperty('jpeg')
    for (const b of [await wide().png().toBuffer(), await wide().gif().toBuffer(), await wide().webp().toBuffer()]) expect(await cleanPicture(b, person512)).toEqual({ error: 'That picture is too large. Pick a smaller one.' })
  }, 30_000)
  it('refuses a fake, an SVG, a broken file, a file over 5 MB, no file, and a small file that unpacks to a huge picture', async () => {
    const bomb = await sharp({ create: { width: 12000, height: 12000, channels: 3, background: '#000' }, limitInputPixels: false }).png({ compressionLevel: 9 }).toBuffer()
    expect(bomb.length).toBeLessThan(1_000_000)
    const bad = [Buffer.from('<html>hi</html>'), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>'), (await jpeg()).subarray(0, 300), Buffer.concat([await jpeg(), Buffer.alloc(5 * 1024 * 1024)]), bomb]
    for (const b of bad) expect((await post(person.POST, { who: REP_A }, 'me', b)).status).toBe(400)
    expect(await cleanPicture(bomb, person512)).toEqual({ error: 'That picture is too large. Pick a smaller one.' })
    expect((await call(person.POST, { who: REP_A }, 'me', { method: 'POST' })).status).toBe(400)
    expect(files()).toEqual([])
    expect(row('users', REP_A).sisu_photo_path).toBeNull()
  })
})
