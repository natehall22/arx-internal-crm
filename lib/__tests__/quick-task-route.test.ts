/** @jest-environment node */
/**
 * "+ Task" (owner, 2026-12-23): from the job card and from a note. Both go through POST /api/reminders → the ONE creator: linked to
 * the job, one audit row each; a repeat of the same save makes one task; a note is never handed to someone who cannot read it.
 */
jest.mock('@/lib/push-apns', () => ({ sendPushToUserBackground: jest.fn() }))
jest.mock('@/lib/calendar/connection', () => ({ getCalendarClient: jest.fn(async () => null), calendarConnectedUserIds: jest.fn(async () => new Set()) }))
jest.mock('@/lib/org-features-server', () => ({ orgFeatureOffResponse: jest.fn(async () => null) }))
let me: Record<string, unknown>
let db: ReturnType<typeof make>
jest.mock('@/lib/auth', () => ({ requireAuthApi: jest.fn(async () => ({ profile: me })) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))
jest.mock('@/lib/threads/viewer', () => ({
  resolveThreadViewer: jest.fn(async (_a: unknown, p: { id: string; org_id: string; role: string }) => ({
    userId: p.id, orgId: p.org_id, ownerLike: p.role === 'admin', jobBoard: p.role !== 'setter', managerLike: false,
    setterLike: p.role === 'setter', closerLike: false, pricingBarred: p.role === 'setter', categoryScope: undefined,
  })),
}))

jest.mock('@/lib/threads/api', () => ({
  threadAuth: jest.fn(async () => {
    const { resolveThreadViewer } = jest.requireMock('@/lib/threads/viewer')
    return { admin: db.client, profile: me, viewer: await resolveThreadViewer(db.client, me) }
  }),
  threadDeal: jest.fn(async () => ({ id: '00000000-0000-4000-8000-000000000006', customer_id: '00000000-0000-4000-8000-000000000004', owner_user_id: '00000000-0000-4000-8000-000000000001', setter_user_id: null, lead_id: null })),
}))
jest.mock('@/lib/threads/notify', () => ({ notifyMessage: jest.fn(async () => undefined) }))
jest.mock('@/lib/org-features', () => ({ loadOrgFeatures: jest.fn(async () => ({ reminders: true })) }))

import { DELETE } from '@/app/api/reminders/[id]/route'
import { POST } from '@/app/api/reminders/route'
import { POST as POST_NOTE } from '@/app/api/threads/[dealId]/messages/route'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = '11111111-1111-4111-8111-111111111111'
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [OWNER, SAM, SETTER, CUST, JOB, DEAL, NOTE, PRIVATE_NOTE] = [1, 2, 3, 4, 5, 6, 7, 8].map(id)
const make = () => {
  let seq = 100
  return createFakeDb({
    orgs: [{ id: ORG, timezone: 'America/New_York', settings: {} }],
    users: [
      { id: OWNER, org_id: ORG, active: true, full_name: 'Olive Owner', role: 'admin' },
      { id: SAM, org_id: ORG, active: true, full_name: 'Sam Ops', role: 'operations' },
      { id: SETTER, org_id: ORG, active: true, full_name: 'Sid Setter', role: 'setter' },
    ],
    customers: [{ id: CUST, org_id: ORG, name: 'Donnell Weston' }],
    opportunities: [{ id: DEAL, org_id: ORG, customer_id: CUST, owner_user_id: OWNER, setter_user_id: null, lead_id: null }],
    production_jobs: [{ id: JOB, org_id: ORG }],
    activities: [
      { id: NOTE, org_id: ORG, opportunity_id: DEAL, production_job_id: JOB, customer_id: CUST, audience: 'production', restricted_pricing: false, user_id: OWNER, deleted_at: null, visible_user_ids: null },
      { id: PRIVATE_NOTE, org_id: ORG, opportunity_id: DEAL, production_job_id: JOB, customer_id: CUST, audience: 'private', restricted_pricing: false, user_id: OWNER, deleted_at: null, visible_user_ids: [SAM] },
    ],
    notifications: [{ id: id(20), org_id: ORG, recipient_user_id: OWNER, activity_id: NOTE, resolved_at: null, resolution: null }],
    ai_audit_log: [], threads: [], thread_members: [],
    reminders: [], reminder_changes: [], opportunity_closers: [], referral_partners: [], properties: [],
  }, { idFactory: () => `00000000-0000-4000-8000-${String(seq++).padStart(12, '0')}` })
}
const profile = (uid: string, role: string) => ({ id: uid, org_id: ORG, role, full_name: 'Me', active: true })
const post = async (body: Record<string, unknown>) => {
  const res = await POST(new Request('http://x/api/reminders', { method: 'POST', body: JSON.stringify(body) }))
  return { status: res.status, out: await res.json() }
}
const table = (name: string) => db.tables[name] as Array<Record<string, unknown>>
const due = '2099-01-05'

beforeEach(() => {
  db = make()
  me = profile(OWNER, 'admin')
})

test('from the job card: linked to the job, one audit row without the text', async () => {
  const r = await post({ jobId: JOB, customerId: CUST, assigneeId: SAM, dueOn: due, body: 'Order drip edge', clientId: id(50) })
  expect(r.status).toBe(201)
  expect(table('reminders')).toEqual([expect.objectContaining({ job_id: JOB, customer_id: CUST, assignee_user_id: SAM, created_by: OWNER, body: 'Order drip edge' })])
  expect(table('reminder_changes')).toEqual([expect.objectContaining({ reminder_id: r.out.reminder.id, changed_by: OWNER })])
  expect(JSON.stringify(table('reminder_changes'))).not.toContain('drip edge')
})

test('the same save twice (double tap, lost answer) is one task, one audit row, one bell', async () => {
  const body = { jobId: JOB, assigneeId: SAM, dueOn: due, body: 'Call the city', clientId: id(51) }
  const a = await post(body)
  const b = await post(body)
  expect([a.status, b.status]).toEqual([201, 201])
  expect(b.out.reminder.id).toBe(a.out.reminder.id)
  expect(table('reminders')).toHaveLength(1)
  expect(table('reminder_changes')).toHaveLength(1)
  expect(table('notifications').filter((n) => n.type === 'reminder_assigned')).toHaveLength(1)
})

test('from a note: the record comes from the note (not the request), one audit row, my waiting item clears', async () => {
  const r = await post({ fromMessageId: NOTE, jobId: id(999), customerId: id(998), assigneeId: SAM, dueOn: due, body: 'Get the permit', clientId: id(52) })
  expect(r.status).toBe(201)
  expect(table('reminders')).toEqual([expect.objectContaining({ job_id: JOB, customer_id: CUST, assignee_user_id: SAM })])
  expect(table('reminder_changes')).toHaveLength(1)
  expect(table('notifications').find((n) => n.id === id(20))!.resolved_at).toBeTruthy()
})

test('a note is not handed to someone who cannot read it', async () => {
  const r = await post({ fromMessageId: NOTE, assigneeId: SETTER, dueOn: due, body: 'Ops talk' })
  expect(r).toMatchObject({ status: 403, out: { error: expect.stringContaining('can’t see that note') } })
  expect(table('reminders')).toHaveLength(0)
})

test('a private note makes a private task; a listed reader who is not an admin cannot', async () => {
  expect((await post({ fromMessageId: PRIVATE_NOTE, assigneeId: SAM, dueOn: due, body: 'Quietly' })).status).toBe(201)
  expect(table('reminders')[0]).toMatchObject({ is_private: true })
  me = profile(SAM, 'operations')
  expect((await post({ fromMessageId: PRIVATE_NOTE, assigneeId: SAM, dueOn: due, body: 'Quietly' })).status).toBe(403)
  me = profile(SETTER, 'setter')
  expect((await post({ fromMessageId: PRIVATE_NOTE, assigneeId: SETTER, dueOn: due, body: 'x' })).status).toBe(404)
  expect(table('reminders')).toHaveLength(1)
})

const undo = async (rid: string, q = '') => {
  const res = await DELETE(new Request(`http://x/api/reminders/${rid}${q}`, { method: 'DELETE' }), { params: { id: rid } })
  return res.status
}
/** The database stamps both on insert; the fake does not. */
const stamped = (at = new Date()) => Object.assign(table('reminders')[0], { created_at: at.toISOString(), updated_at: at.toISOString(), done_at: null })

test('Undo removes the task (never "done"): audit row, the bell withdrawn, my waiting item open again', async () => {
  const r = await post({ fromMessageId: NOTE, assigneeId: SAM, dueOn: due, body: 'Get the permit' })
  stamped()
  expect(table('notifications').filter((n) => n.type === 'reminder_assigned')).toHaveLength(1)
  expect(await undo(r.out.reminder.id, `?fromMessageId=${NOTE}`)).toBe(200)
  expect(table('reminders')).toHaveLength(0)
  expect(table('notifications').filter((n) => n.type === 'reminder_assigned')).toHaveLength(0)
  expect(table('notifications').find((n) => n.id === id(20))!.resolved_at).toBeNull()
  expect(table('ai_audit_log')).toEqual([expect.objectContaining({ tool: 'reminders.cancel', user_id: OWNER, record_ids: [r.out.reminder.id, SAM] })])
})

test('Undo is refused for someone else, an edited task, a finished one and an old one: the task and its bell stay', async () => {
  const r = await post({ jobId: JOB, assigneeId: SAM, dueOn: due, body: 'Call the city' })
  stamped()
  me = profile(SAM, 'operations')
  expect(await undo(r.out.reminder.id)).toBe(404)
  me = profile(OWNER, 'admin')
  table('reminders')[0].updated_at = new Date(Date.now() + 1000).toISOString()
  expect(await undo(r.out.reminder.id)).toBe(409)
  stamped()
  table('reminders')[0].done_at = new Date().toISOString()
  expect(await undo(r.out.reminder.id)).toBe(409)
  stamped(new Date(Date.now() - 120_000))
  expect(await undo(r.out.reminder.id)).toBe(409)
  expect(table('reminders')).toHaveLength(1)
  expect(table('notifications').filter((n) => n.type === 'reminder_assigned')).toHaveLength(1)
  expect(table('ai_audit_log')).toHaveLength(0)
})

const sendWithTask = async (assigneeId: string, extra: Record<string, unknown> = {}) => {
  const res = await POST_NOTE(new Request('http://x/api/threads/d/messages', { method: 'POST', body: JSON.stringify({ body: 'Order the drip edge', audience: 'production', clientId: id(60), task: { assigneeId, dueOn: due, body: 'Order the drip edge', ...extra } }) }), { params: { dealId: DEAL } })
  return res.status
}

test('note + task: a task that would be refused stops the note too (nothing half-sent)', async () => {
  expect(await sendWithTask(SETTER)).toBe(403)
  expect(await sendWithTask(SAM, { dueOn: '2000-01-01' })).toBe(400)
  expect(await sendWithTask(id(999))).toBe(400)
  expect(table('activities')).toHaveLength(2)
  expect(table('reminders')).toHaveLength(0)
  expect(table('threads')).toHaveLength(0)
  expect(await sendWithTask(SAM)).toBe(200)
  expect(table('activities')).toHaveLength(3)
})
