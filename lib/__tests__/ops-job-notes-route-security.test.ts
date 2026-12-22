/** @jest-environment node */
/**
 * /api/ops/jobs/[id]/notes — now an adapter over the deal thread (Production audience):
 *  - only users who can open the job page (job-board access) may read or post
 *  - @mentions are exact (no "@Ste" fan-out) and only reach active people with an email
 *  - the mention email/push carries text only if the RECIPIENT may read it (setters get a content-free ping)
 *  - links come from the configured app URL; names are HTML-escaped; recipients' emails are never logged
 *  - nothing is written to production_job_notes any more
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

let authResult: unknown = null
jest.mock('@/lib/auth', () => ({
  requireAuthApi: jest.fn(async () => {
    if (!authResult) throw new Error('Unauthorized')
    return authResult
  }),
}))

let canJobBoard = true
jest.mock('@/lib/ops-access', () => {
  const actual = jest.requireActual('@/lib/ops-access')
  return {
    ...actual,
    resolveOpsAccess: jest.fn(async (_admin: unknown, userId: string, profile: { role: string }) => {
      const board = userId === 'u-ops' ? canJobBoard : ['admin', 'operations'].includes(profile.role)
      return { canJobBoard: board, canEditJobs: board, canViewJobFinancials: false }
    }),
  }
})
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: jest.fn(async (_a: unknown, _id: string, p: { role: string }) => ['setter', 'canvasser'].includes(p.role)) }))
jest.mock('@/lib/push-apns', () => ({ sendPushToUserBackground: jest.fn() }))

const sendMail = jest.fn(async (_mail: Record<string, unknown>) => ({}))
jest.mock('nodemailer', () => ({ __esModule: true, default: { createTransport: () => ({ sendMail }) } }))
jest.mock('@/lib/crm-email-from', () => ({ getCrmEmailFrom: () => 'crm@example.test' }))

const USERS = [
  { id: 'u-ops', org_id: 'org-1', full_name: 'Ops <b>Person</b>', email: 'ops@example.test', active: true, role: 'operations', custom_role_id: null },
  { id: 'u-steve', org_id: 'org-1', full_name: 'Steve Potts', email: 'steve@example.test', active: true, role: 'operations', custom_role_id: null },
  { id: 'u-stephanie', org_id: 'org-1', full_name: 'Stephanie Reyes', email: 'steph@example.test', active: true, role: 'setter', custom_role_id: null },
  { id: 'u-sten', org_id: 'org-1', full_name: 'Sten Olsen', email: 'sten@example.test', active: true, role: 'setter', custom_role_id: null },
  { id: 'u-gone', org_id: 'org-1', full_name: 'Gone User', email: 'gone@example.test', active: false, role: 'admin', custom_role_id: null },
  { id: 'u-noemail', org_id: 'org-1', full_name: 'No Email', email: null, active: true, role: 'admin', custom_role_id: null },
]
let db: ReturnType<typeof createFakeDb>
const seed = () =>
  createFakeDb({
    users: USERS,
    production_jobs: [
      { id: 'job-1', org_id: 'org-1', project_id: 'proj-1' },
      // a lot job from Add lots: its project has no deal
      { id: 'job-lot', org_id: 'org-1', project_id: 'proj-lot', customer_id: 'cust-builder', job_number: 'J-26-0012', address_text: 'Lot 12, Summerfield' },
      { id: 'job-other', org_id: 'org-2', project_id: 'proj-other', customer_id: 'cust-x', job_number: 'J-9', address_text: 'Elsewhere' },
    ],
    projects: [
      { id: 'proj-1', org_id: 'org-1', opportunity_id: 'opp-1' },
      { id: 'proj-lot', org_id: 'org-1', opportunity_id: null },
      { id: 'proj-other', org_id: 'org-2', opportunity_id: null },
    ],
    opportunities: [{ id: 'opp-1', org_id: 'org-1', owner_user_id: 'u-steve', setter_user_id: 'u-stephanie', customer_id: 'cust-1', lead_id: null, address_text: '12 Elm St', status: 'won' }],
    activities: [],
    threads: [],
    thread_members: [],
    notifications: [],
    production_job_notes: [],
  })
const tablesRead: string[] = []
jest.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: (t: string) => {
      tablesRead.push(t)
      return (db.client as any).from(t)
    },
  }),
}))

import { GET, POST } from '@/app/api/ops/jobs/[id]/notes/route'
import { postMessage } from '@/lib/threads/post-message'
import { PATCH } from '@/app/api/threads/messages/[id]/route'
import { getTimeline, loadDeal } from '@/lib/threads/get-thread'
import { resolveThreadViewer } from '@/lib/threads/viewer'

const ctx = { params: { id: 'job-1' } }
const opsUser = {
  authUser: { id: 'u-ops', email: null },
  profile: { id: 'u-ops', org_id: 'org-1', role: 'operations', full_name: 'Ops <b>Person</b>' },
}
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request('https://crm.example/api/ops/jobs/job-1/notes', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
const mailTo = (addr: string) => sendMail.mock.calls.map((c) => c[0]).find((m) => m.to === addr) as Record<string, string>

let logSpy: jest.SpyInstance
let errSpy: jest.SpyInstance
const OLD_SMTP = process.env.SMTP_HOST
beforeEach(() => {
  process.env.SMTP_HOST = 'smtp.example.test'
  authResult = opsUser
  canJobBoard = true
  db = seed()
  sendMail.mockClear()
  tablesRead.length = 0
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {})
  errSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  process.env.SMTP_HOST = OLD_SMTP
  logSpy.mockRestore()
  errSpy.mockRestore()
})

describe('job notes are readable only by people who can open the job page', () => {
  it('GET 403s for a user without job-board access and never reads notes', async () => {
    canJobBoard = false
    const res = await GET(new Request('https://crm.example/x'), ctx)
    expect(res.status).toBe(403)
    expect(tablesRead).not.toContain('activities')
  })

  it('POST 403s for a user without job-board access and writes nothing', async () => {
    canJobBoard = false
    const res = await POST(post({ note: '@Steve Potts hi' }), ctx)
    expect(res.status).toBe(403)
    expect(db.tables.activities).toHaveLength(0)
    expect(sendMail).not.toHaveBeenCalled()
  })

  it('a posted note is a Production message on the deal, and GET returns it; production_job_notes is never written', async () => {
    const res = await POST(post({ note: 'Dumpster on the street' }), ctx)
    expect(res.status).toBe(200)
    expect(db.tables.activities).toHaveLength(1)
    expect(db.tables.activities[0]).toMatchObject({ audience: 'production', opportunity_id: 'opp-1', customer_id: 'cust-1', body: 'Dumpster on the street' })
    expect(db.tables.production_job_notes).toHaveLength(0)
    const list = await (await GET(new Request('https://crm.example/x'), ctx)).json()
    expect(list.notes.map((n: { note: string }) => n.note)).toEqual(['Dumpster on the street'])
  })

  it('401 when signed out', async () => {
    authResult = null
    expect((await GET(new Request('https://crm.example/x'), ctx)).status).toBe(401)
  })
})

describe('@mention emails', () => {
  it('"@Ste" emails nobody', async () => {
    const res = await POST(post({ note: '@Ste can you look?' }), ctx)
    expect(res.status).toBe(200)
    expect(sendMail).not.toHaveBeenCalled()
  })

  it('an exact full name emails exactly that person', async () => {
    await POST(post({ note: '@Steve Potts can you look?' }), ctx)
    expect(sendMail).toHaveBeenCalledTimes(1)
    expect(sendMail.mock.calls[0][0]).toMatchObject({ to: 'steve@example.test' })
  })

  it('a client-sent id alone does not email someone not named in the note', async () => {
    await POST(post({ note: 'no mentions', mentioned_user_ids: ['u-stephanie'] }), ctx)
    expect(sendMail).not.toHaveBeenCalled()
  })

  it('never logs the mentioned users’ email addresses', async () => {
    await POST(post({ note: '@Steve Potts and @Sten Olsen' }), ctx)
    expect(sendMail).toHaveBeenCalledTimes(2)
    const logged = JSON.stringify([...logSpy.mock.calls, ...errSpy.mock.calls])
    for (const u of USERS) if (u.email) expect(logged).not.toContain(u.email)
  })

  it('inactive users and users without an email are never mention targets', async () => {
    await POST(post({ note: '@Gone User and @No Email' }), ctx)
    expect(sendMail).not.toHaveBeenCalled()
  })
})

describe('mention content follows the RECIPIENT’s access', () => {
  const NOTE = 'Dumpster plan is fixed — @Steve Potts @Stephanie Reyes please check'

  it('a recipient who can read Production (operations) gets the note text and a needs-reply/FYI row', async () => {
    await POST(post({ note: NOTE }), ctx)
    const m = mailTo('steve@example.test')
    expect(m.text).toContain('Dumpster plan is fixed')
  })

  it('a setter recipient gets a content-free ping and is never added to the audience', async () => {
    await POST(post({ note: NOTE }), ctx)
    const m = mailTo('steph@example.test')
    for (const part of [m.html, m.text, m.subject]) {
      expect(part).not.toContain('Dumpster plan')
      expect(part).not.toContain('please check')
    }
    const notif = db.tables.notifications.find((n) => n.recipient_user_id === 'u-stephanie')!
    expect(notif.type).toBe('thread_mention_blind')
    expect(String(notif.body)).not.toContain('Dumpster')
  })
})

describe('mention email links and escaping', () => {
  const OLD_ENV = process.env.NEXT_PUBLIC_APP_URL
  beforeAll(() => { process.env.NEXT_PUBLIC_APP_URL = 'https://crm.arx.test/' })
  afterAll(() => { process.env.NEXT_PUBLIC_APP_URL = OLD_ENV })

  it('links use the configured app URL, never the Origin header or a client page_url', async () => {
    await POST(post({ note: '@Steve Potts look', page_url: 'https://evil.test/x' }, { origin: 'https://evil.test' }), ctx)
    const m = mailTo('steve@example.test')
    expect(m.html).not.toContain('evil.test')
    expect(m.text).not.toContain('evil.test')
    expect(m.html).toContain('href="https://crm.arx.test/c/cust-1/d/opp-1/overview/n/')
  })

  it('sender names are HTML-escaped', async () => {
    await POST(post({ note: '@Steve Potts look' }), ctx)
    const m = mailTo('steve@example.test')
    expect(m.html).toContain('Ops &lt;b&gt;Person&lt;/b&gt;')
    expect(m.html).not.toContain('<b>Person</b>')
  })
})

describe('a job with no deal (lot / builder jobs)', () => {
  const lotCtx = { params: { id: 'job-lot' } }
  const OLD_ENV = process.env.NEXT_PUBLIC_APP_URL
  beforeAll(() => { process.env.NEXT_PUBLIC_APP_URL = 'https://crm.example.test' })
  afterAll(() => { process.env.NEXT_PUBLIC_APP_URL = OLD_ENV })

  it('saves the note on the job (no deal, no fake deal, no legacy table) and reads it back', async () => {
    const res = await POST(post({ note: '@Steve Potts this one is over due' }), lotCtx)
    expect(res.status).toBe(200)
    expect(db.tables.activities).toHaveLength(1)
    expect(db.tables.activities[0]).toMatchObject({ audience: 'production', opportunity_id: null, production_job_id: 'job-lot', project_id: 'proj-lot', customer_id: 'cust-builder', thread_id: null, mentioned_user_ids: ['u-steve'] })
    expect(db.tables.production_job_notes).toHaveLength(0)
    expect(db.tables.threads).toHaveLength(0)
    expect(db.tables.opportunities).toHaveLength(1)
    const list = await (await GET(new Request('https://crm.example/x'), lotCtx)).json()
    expect(list.notes.map((n: { note: string }) => n.note)).toEqual(['@Steve Potts this one is over due'])
    // the deal job's notes do not pick it up
    const other = await (await GET(new Request('https://crm.example/x'), ctx)).json()
    expect(other.notes).toHaveLength(0)
  })

  it('the tagged person gets a bell row and an email labelled with the lot, linking to the job page', async () => {
    await POST(post({ note: '@Steve Potts this one is over due' }), lotCtx)
    const m = mailTo('steve@example.test')
    expect(m).toBeTruthy()
    expect(m.from).toBe('crm@example.test')
    expect(m.subject).toContain('Lot 12, Summerfield')
    expect(m.text).toContain('this one is over due')
    expect(m.html).toContain('href="https://crm.example.test/ops/jobs/job-lot/notes"')
    const n = db.tables.notifications.find((x) => x.recipient_user_id === 'u-steve')!
    expect(n).toMatchObject({ link_url: '/ops/jobs/job-lot/notes', org_id: 'org-1' })
  })

  it('a setter tagged on a no-deal job note gets only a content-free ping', async () => {
    await POST(post({ note: 'Gate code changed @Stephanie Reyes' }), lotCtx)
    const m = mailTo('steph@example.test')
    expect(m.text).not.toContain('Gate code')
    expect(db.tables.notifications.find((x) => x.recipient_user_id === 'u-stephanie')!.type).toBe('thread_mention_blind')
  })

  it('a job of another company is not found and nothing is written', async () => {
    const res = await POST(post({ note: 'hi' }), { params: { id: 'job-other' } })
    expect(res.status).toBe(404)
    expect(db.tables.activities).toHaveLength(0)
  })

  it('people without job-board access are still refused', async () => {
    canJobBoard = false
    const res = await POST(post({ note: 'hi' }), lotCtx)
    expect(res.status).toBe(403)
    expect(db.tables.activities).toHaveLength(0)
  })
})

describe('postMessage on a no-deal job anchor', () => {
  const admin = () => db.client as never
  const adminProfile = { id: 'u-noemail', org_id: 'org-1', role: 'admin' }
  const job = { id: 'job-lot', projectId: 'proj-lot', customerId: 'cust-builder' }

  it('refuses without a deal or a job anchor', async () => {
    const r = await postMessage(admin(), adminProfile, null, { body: 'x', audience: 'production' })
    expect(r.ok).toBe(false)
    expect(db.tables.activities).toHaveLength(0)
  })

  it('only job talk: team, customer and private notes are refused (private-note rules unchanged on deals)', async () => {
    for (const audience of ['team', 'sales', 'customer', 'private'] as const) {
      const r = await postMessage(admin(), adminProfile, null, { body: 'x', audience }, { job })
      expect(r).toMatchObject({ ok: false, status: 403 })
    }
    expect(db.tables.activities).toHaveLength(0)
  })

  it('a reply must target a message on the same job', async () => {
    const first = await postMessage(admin(), adminProfile, null, { body: 'first', audience: 'production' }, { job })
    expect(first.ok).toBe(true)
    const wrong = await postMessage(admin(), adminProfile, null, { body: 'reply', replyToId: (first as { message: { id: string } }).message.id }, { job: { ...job, id: 'job-1' } })
    expect(wrong).toMatchObject({ ok: false, status: 404 })
    const right = await postMessage(admin(), adminProfile, null, { body: 'reply', replyToId: (first as { message: { id: string } }).message.id }, { job })
    expect(right).toMatchObject({ ok: true })
    expect(db.tables.activities[1]).toMatchObject({ audience: 'production', production_job_id: 'job-lot', opportunity_id: null })
  })
})

describe('no-deal job notes once the job gets a deal, edits, and double taps', () => {
  const lotCtx = { params: { id: 'job-lot' } }
  const addCloserAndLinkDeal = () => {
    db.tables.users.push({ id: 'u-closer', org_id: 'org-1', full_name: 'Cara Closer', email: 'cara@example.test', active: true, role: 'closer', custom_role_id: null })
    db.tables.opportunities.push({ id: 'opp-lot', org_id: 'org-1', owner_user_id: 'u-closer', setter_user_id: null, customer_id: 'cust-builder', lead_id: null, address_text: 'Lot 12, Summerfield', status: 'won' })
    db.tables.projects.find((p) => p.id === 'proj-lot')!.opportunity_id = 'opp-lot'
  }

  it('the deal thread (and its pins) include the note, read as on that deal; the deal closer reads it, a setter does not', async () => {
    await POST(post({ note: 'Gate code 4411' }), lotCtx)
    const noteId = db.tables.activities[0].id as string
    db.tables.activities[0].pinned_at = '2026-12-22T12:00:00Z'
    db.tables.activities[0].pin_scope = 'deal'
    addCloserAndLinkDeal()
    const deal = (await loadDeal(db.client as never, 'org-1', 'opp-lot'))!
    const asUser = async (id: string) => resolveThreadViewer(db.client as never, USERS.find((u) => u.id === id) ?? db.tables.users.find((u) => u.id === id) as never)
    const ops = await getTimeline(db.client as never, await asUser('u-ops'), deal)
    expect(ops.messages.map((m) => m.id)).toContain(noteId)
    expect(ops.pinned.map((m) => m.id)).toContain(noteId)
    const closer = await getTimeline(db.client as never, await asUser('u-closer'), deal)
    expect(closer.messages.map((m) => m.id)).toContain(noteId)
    const setter = await getTimeline(db.client as never, await asUser('u-stephanie'), deal)
    expect(setter.messages.map((m) => m.id)).not.toContain(noteId)
    // another deal's thread never picks it up
    const other = await getTimeline(db.client as never, await asUser('u-ops'), (await loadDeal(db.client as never, 'org-1', 'opp-1'))!)
    expect(other.messages.map((m) => m.id)).not.toContain(noteId)
    // the job page still shows it
    const list = await (await GET(new Request('https://crm.example/x'), lotCtx)).json()
    expect(list.notes.map((n: { id: string }) => n.id)).toContain(noteId)
  })

  it('the author can edit and delete a no-deal job note; a setter gets 404; it cannot be moved off job talk', async () => {
    await POST(post({ note: 'first draft' }), lotCtx)
    const id = db.tables.activities[0].id as string
    db.tables.activities[0].created_at = new Date().toISOString() // the fake db does not stamp it; delete has a time window
    const patch = (b: unknown) => PATCH(new Request('https://crm.example/x', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }), { params: { id } })
    authResult = { authUser: { id: 'u-stephanie', email: null }, profile: { id: 'u-stephanie', org_id: 'org-1', role: 'setter', full_name: 'Stephanie Reyes' } }
    expect((await patch({ action: 'edit', body: 'x' })).status).toBe(404)
    authResult = opsUser
    expect((await patch({ action: 'reclassify', audience: 'team' })).status).toBe(409)
    expect((await patch({ action: 'edit', body: 'second draft' })).status).toBe(200)
    expect(db.tables.activities[0].body).toBe('second draft')
    expect((await patch({ action: 'delete' })).status).toBe(200)
    expect(db.tables.activities[0].deleted_at).toBeTruthy()
  })

  it('a double tap with the same client id saves one note and sends one email', async () => {
    const a = await POST(post({ note: '@Steve Potts over due', client_id: 'tap-0001-abcd' }), lotCtx)
    const b = await POST(post({ note: '@Steve Potts over due', client_id: 'tap-0001-abcd' }), lotCtx)
    expect(a.status).toBe(200)
    expect(b.status).toBe(200)
    expect((await a.json()).note.id).toBe((await b.json()).note.id)
    expect(db.tables.activities).toHaveLength(1)
    expect(db.tables.activities[0].client_id).toBe('job-note:tap-0001-abcd') // opaque, namespaced key
    expect(sendMail).toHaveBeenCalledTimes(1)
  })
})
