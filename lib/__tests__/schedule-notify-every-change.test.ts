/** @jest-environment node */
/**
 * Review 2026-12-23 of the drag-to-book branch:
 *   HIGH 1  the crew's calendar moves on every change; Outlook is updated (never skipped) and Google uses externalOnly.
 *   HIGH 2  every change (crew phone roll, nightly auto-roll, person) goes through the one notify path.
 *   MEDIUM 4 before the notices migration: the old invite email ('all') and no silence.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

jest.mock('@/lib/supplier-orders', () => ({ refreshMaterialsOrderedFromSuppliers: jest.fn(async () => undefined) }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
jest.mock('@/lib/company-links', () => ({ ...jest.requireActual('@/lib/company-links'), orgAppUrl: async () => 'https://crm.example.test' }))
jest.mock('@/lib/push-apns', () => ({ sendPushToUserBackground: jest.fn() }))
jest.mock('@/lib/auth', () => ({ requireAuthApi: jest.fn(async () => ({ authUser: { id: 'u-ops' }, profile: { id: 'u-ops', org_id: 'org-1', role: 'operations', custom_role_id: null } })) }))
jest.mock('@/lib/ops-access', () => ({ ...jest.requireActual('@/lib/ops-access'), resolveOpsAccess: jest.fn(async () => ({ canJobBoard: true, canEditJobs: true, canViewJobFinancials: false })) }))
let routeDb: { client: unknown } | null = null
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => routeDb?.client }))

/** Which calendar the nominated account has: a Google stand-in that records sendUpdates, or the REAL Outlook client over a mocked fetch. */
let provider: 'google' | 'outlook' = 'google'
const googleCalls: Array<{ op: string; sendUpdates?: string }> = []
jest.mock('@/lib/calendar/connection', () => {
  const actual = jest.requireActual('@/lib/calendar/connection')
  return {
    ...actual,
    getCalendarClient: jest.fn(async () => {
      if (provider === 'outlook') return jest.requireActual('@/lib/calendar/microsoft-calendar').microsoftClient('tok', 'America/New_York')
      return {
        provider: 'google',
        createEvent: async (_e: unknown, _c: string, sendUpdates?: string) => (googleCalls.push({ op: 'create', sendUpdates }), { id: 'ev-new' }),
        updateEvent: async (_id: string, _e: unknown, _c: string, sendUpdates?: string) => (googleCalls.push({ op: 'update', sendUpdates }), {}),
        deleteEvent: async (_id: string, _c: string, sendUpdates?: string) => void googleCalls.push({ op: 'delete', sendUpdates }),
      }
    }),
  }
})

const ORG = 'org-1'
const NOW = new Date('2026-11-10T15:00:00Z') // Tuesday

function seed(opts: { noticesTable?: boolean } = {}) {
  googleCalls.length = 0
  const db = createFakeDb(
    {
      orgs: [{ id: ORG, name: 'Co', phone: null, install_scheduling_user_id: 'u-sched', install_scheduling_calendar_id: null, settings: {}, timezone: 'America/New_York' }],
      org_trades: [{ org_id: ORG, slug: 'grading', label: 'Grading', sort: 1, active: true, match_keywords: [] }],
      production_jobs: [{ id: 'j1', org_id: ORG, project_id: 'p1', job_number: '26-0201', customer_id: 'c1', job_type: 'grading', status: 'scheduled', address_text: '9 Lot Ln', scheduled_date: '2026-11-13', install_days: 1, assigned_sub_id: 's1', cancelled_at: null }],
      projects: [{ id: 'p1', org_id: ORG, opportunity_id: null }],
      work_orders: [{ id: 'w1', org_id: ORG, job_id: 'j1', trade: 'grading', trade_source: 'manual', work_order_type: 'install', status: 'scheduled', assigned_sub_id: 's1', scheduled_date: '2026-11-13', scheduled_time_start: null, install_days: 1, crew_link_token: 'tok', install_google_event_id: 'evt-1', install_calendar_id: 'primary' }],
      sub_contractors: [{ id: 's1', org_id: ORG, company_name: 'Grade Crew', scheduling_email: 'crew@outlook.test', active: true }],
      customers: [{ id: 'c1', name: 'Builder Co' }],
      crew_members: [],
      users: [],
      notifications: [],
      work_order_moves: [],
      ...(opts.noticesTable === false ? {} : { schedule_notices: [] }),
    },
    { rpc: { record_work_order_moves: () => 1 } }
  )
  if (opts.noticesTable !== false) return db
  // Before migration 202612230200: the table is not there (PostgREST answers PGRST205).
  const missing = { data: null, error: { code: 'PGRST205', message: 'Could not find the table public.schedule_notices' } }
  const stub: unknown = new Proxy(() => undefined, {
    get: (_t, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve(missing).then(ok) : () => stub),
  })
  const client = db.client as unknown as { from: (t: string) => unknown }
  const from = client.from.bind(client)
  client.from = (t: string) => (t === 'schedule_notices' ? stub : from(t))
  return db
}

/** The real Outlook client's HTTP calls (Graph). The event has the crew as a guest. */
const graph: Array<{ method: string; url: string; body?: Record<string, unknown> }> = []
const realFetch = global.fetch
function outlookFetch() {
  graph.length = 0
  global.fetch = jest.fn(async (url: unknown, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? 'GET'
    graph.push({ method, url: String(url), body: init?.body ? JSON.parse(init.body) : undefined })
    const body = method === 'GET' ? { attendees: [{ emailAddress: { address: 'crew@outlook.test' } }] } : { id: 'evt-1', subject: 'x' }
    return { ok: true, status: method === 'DELETE' ? 204 : 200, headers: new Headers(), json: async () => body, text: async () => JSON.stringify(body) } as unknown as Response
  }) as unknown as typeof global.fetch
}
afterEach(() => {
  global.fetch = realFetch
  provider = 'google'
})

const after = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000)

describe('HIGH 1: the crew calendar moves on every change, with the least noise (batched)', () => {
  it('Outlook: no calendar call at the drag; after the quiet delay ONE PATCH moves the guest event (never skipped, never stale)', async () => {
    provider = 'outlook'
    outlookFetch()
    const db = seed()
    const { rollWorkOrder } = await import('@/lib/work-order-roll')
    const { flushScheduleCalendars } = await import('@/lib/schedule-calendar-batch')
    const res = await rollWorkOrder(db.client, ORG, 'w1', { reason: null, by: { userId: 'u1', subId: null }, schedulingUserId: 'u1', expectFrom: '2026-11-13', now: NOW })
    expect(res).toMatchObject({ ok: true, to: '2026-11-16' })
    expect(graph).toEqual([])
    expect(await flushScheduleCalendars(db.client, ORG, after(1))).toEqual({ sent: 0 }) // inside the 2-minute window
    expect(await flushScheduleCalendars(db.client, ORG, after(3))).toEqual({ sent: 1 })
    const patches = graph.filter((c) => c.method === 'PATCH')
    expect(patches).toHaveLength(1)
    expect(patches[0].url).toContain('/me/events/evt-1')
    expect(JSON.stringify(patches[0].body?.start)).toContain('2026-11-16')
    // The guest stays on the event, so Outlook's own update moves their copy.
    expect(patches[0].body?.attendees).toEqual([{ emailAddress: { address: 'crew@outlook.test' }, type: 'required' }])
    expect(db.tables.work_orders[0]).toMatchObject({ install_sync_failed_at: null, install_sync_error: null })
    expect(await flushScheduleCalendars(db.client, ORG, after(5))).toEqual({ sent: 0 }) // sent once
  })

  it('three drags and an Undo inside the window: no calendar call at all', async () => {
    provider = 'outlook'
    outlookFetch()
    const db = seed()
    const { assignInstallTrade } = await import('@/lib/install-schedule-assign')
    const { flushScheduleCalendars } = await import('@/lib/schedule-calendar-batch')
    const ctx = { orgId: ORG, schedulingUserId: 'u1', by: { userId: 'u1', subId: null } }
    for (const [day, at] of [['2026-11-16', 0], ['2026-11-17', 1], ['2026-11-13', 2]] as const) {
      expect((await assignInstallTrade(db.client, { ...ctx, now: after(at) }, { workOrderId: 'w1', subId: 's1', scheduledDate: day })).status).toBe(200)
    }
    expect(await flushScheduleCalendars(db.client, ORG, after(10))).toEqual({ sent: 0 })
    expect(graph).toEqual([])
    expect(db.tables.schedule_calendar_pending).toHaveLength(0)
  })

  it('a crew still being moved waits: its other trade is held until the crew is quiet', async () => {
    const db = seed()
    db.tables.work_orders.push({ ...db.tables.work_orders[0], id: 'w2', install_google_event_id: 'evt-2' })
    const { assignInstallTrade } = await import('@/lib/install-schedule-assign')
    const { flushScheduleCalendars } = await import('@/lib/schedule-calendar-batch')
    const ctx = { orgId: ORG, schedulingUserId: 'u1', by: { userId: 'u1', subId: null } }
    await assignInstallTrade(db.client, { ...ctx, now: NOW }, { workOrderId: 'w1', subId: 's1', scheduledDate: '2026-11-16' })
    await assignInstallTrade(db.client, { ...ctx, now: after(2) }, { workOrderId: 'w2', subId: 's1', scheduledDate: '2026-11-17' })
    expect(await flushScheduleCalendars(db.client, ORG, after(3))).toEqual({ sent: 0 })
    expect(await flushScheduleCalendars(db.client, ORG, after(5))).toEqual({ sent: 2 })
    expect(googleCalls).toEqual([{ op: 'update', sendUpdates: 'externalOnly' }, { op: 'update', sendUpdates: 'externalOnly' }])
  })

  it('Outlook: "Take off schedule" deletes the guest event (the quiet path still removes it)', async () => {
    provider = 'outlook'
    outlookFetch()
    const db = seed()
    const { removeInstallFromCalendar, INSTALL_QUIET_SEND_UPDATES } = await import('@/lib/install-calendar')
    expect(INSTALL_QUIET_SEND_UPDATES).toBe('externalOnly')
    const r = await removeInstallFromCalendar(db.client, { trade: db.tables.work_orders[0] as never, schedulingUserId: 'u1', quiet: true })
    expect(r).toMatchObject({ ok: true, cleared: true })
    // Graph's standard meeting cancellation (the guest's copy goes away); never a skip.
    expect(graph.some((c) => c.method === 'POST' && c.url.includes('/me/events/evt-1/cancel'))).toBe(true)
  })

  it('Google: the batched write is externalOnly (Google guests silent, Outlook / iCloud guests get the .ics update)', async () => {
    const db = seed()
    const { rollWorkOrder } = await import('@/lib/work-order-roll')
    const { flushScheduleCalendars } = await import('@/lib/schedule-calendar-batch')
    await rollWorkOrder(db.client, ORG, 'w1', { reason: null, by: { userId: 'u1', subId: null }, schedulingUserId: 'u1', expectFrom: '2026-11-13', now: NOW })
    expect(googleCalls).toEqual([])
    await flushScheduleCalendars(db.client, ORG, after(3))
    expect(googleCalls).toEqual([{ op: 'update', sendUpdates: 'externalOnly' }])
  })
})

describe('HIGH 2: crew rolls and the nightly auto-roll go through the one notify path', () => {
  it("a roll from the crew's shared link: that crew is not pushed or texted about its own roll; the calendar still follows", async () => {
    const db = seed()
    const { rollWorkOrder } = await import('@/lib/work-order-roll')
    await rollWorkOrder(db.client, ORG, 'w1', { reason: 'site_not_ready', by: { userId: null, subId: 's1' }, schedulingUserId: '', onlySubId: 's1', expectFrom: '2026-11-13', now: NOW })
    expect(db.tables.schedule_notices).toEqual([])
    expect(db.tables.schedule_calendar_pending).toEqual([expect.objectContaining({ work_order_id: 'w1' })])
  })

  it('LOW 3: a signed-in crew member who rolls their own stop is not pushed; the other member is', async () => {
    const db = seed()
    db.tables.crew_members.push({ org_id: ORG, sub_id: 's1', user_id: 'lead' }, { org_id: ORG, sub_id: 's1', user_id: 'mate' })
    const { rollWorkOrder } = await import('@/lib/work-order-roll')
    const { flushSchedulePush } = await import('@/lib/schedule-notices')
    await rollWorkOrder(db.client, ORG, 'w1', { reason: null, by: { userId: null, subId: 's1', crewUserId: 'lead' }, schedulingUserId: '', onlySubId: 's1', expectFrom: '2026-11-13', now: NOW })
    expect(await flushSchedulePush(db.client, ORG, after(3))).toEqual({ sent: 1 })
    expect((db.tables.notifications as Array<{ recipient_user_id: string }>).map((n) => n.recipient_user_id)).toEqual(['mate'])
  })

  it('the nightly auto-roll queues both the push and the Send schedule entry (no person behind it)', async () => {
    const db = seed()
    db.tables.work_orders[0].scheduled_date = '2026-11-09'
    const { assignInstallTrade } = await import('@/lib/install-schedule-assign')
    const res = await assignInstallTrade(db.client, { orgId: ORG, schedulingUserId: '', by: { userId: null, subId: null } }, { workOrderId: 'w1', subId: 's1', scheduledDate: '2026-11-11', kind: 'auto_roll', expect: { scheduledDate: '2026-11-09' } })
    expect(res.status).toBe(200)
    expect(res.body.quiet).toBe(true)
    expect((db.tables.schedule_notices as Array<{ channel: string; actor_id: unknown }>).map((r) => [r.channel, r.actor_id]).sort()).toEqual([['push', null], ['send', null]])
  })
})

describe('MEDIUM 4: before the migration nobody goes un-told', () => {
  it('no notices table: the calendar sends its invite update to every guest, as before', async () => {
    const db = seed({ noticesTable: false })
    const { assignInstallTrade } = await import('@/lib/install-schedule-assign')
    const res = await assignInstallTrade(db.client, { orgId: ORG, schedulingUserId: 'u1', by: { userId: 'u1', subId: null } }, { workOrderId: 'w1', subId: 's1', scheduledDate: '2026-11-16' })
    expect(res.status).toBe(200)
    expect(res.body.quiet).toBe(false)
    expect(googleCalls).toEqual([{ op: 'update', sendUpdates: 'all' }])
  })

  it('scheduleNoticesReady tells the board to show the banner', async () => {
    const { scheduleNoticesReady } = await import('@/lib/schedule-notices')
    expect(await scheduleNoticesReady(seed({ noticesTable: false }).client, ORG)).toBe(false)
    expect(await scheduleNoticesReady(seed().client, ORG)).toBe(true)
  })
})

describe('MEDIUM 3: "Take off schedule" is a change like any other', () => {
  const takeOff = async () => {
    const { POST } = await import('@/app/api/ops/install-schedule/unassign/route')
    return POST(new Request('http://localhost', { method: 'POST', body: JSON.stringify({ workOrderId: 'w1' }) }))
  }
  it('queues the crew notice and deletes the calendar event (least noise)', async () => {
    const db = seed()
    routeDb = db
    expect((await takeOff()).status).toBe(200)
    expect((db.tables.schedule_notices as Array<{ channel: string; told_day: string }>).map((r) => [r.channel, r.told_day]).sort()).toEqual([['push', '2026-11-13'], ['send', '2026-11-13']])
    expect(googleCalls).toEqual([]) // batched: removed after the delay
    const { flushScheduleCalendars } = await import('@/lib/schedule-calendar-batch')
    await flushScheduleCalendars(db.client as never, ORG, new Date(Date.now() + 3 * 60_000))
    expect(googleCalls).toEqual([{ op: 'delete', sendUpdates: 'externalOnly' }])
  })
  it('before the migration: the calendar cancellation goes to every guest, as before', async () => {
    routeDb = seed({ noticesTable: false })
    expect((await takeOff()).status).toBe(200)
    expect(googleCalls).toEqual([{ op: 'delete', sendUpdates: 'all' }])
  })
})

describe('MEDIUM 2: push quiet hours', () => {
  it('an auto-roll at 1am pushes nobody; the change folds into the 6am overview', async () => {
    const db = seed()
    db.tables.crew_members.push({ org_id: ORG, sub_id: 's1', user_id: 'lead' })
    const { assignInstallTrade } = await import('@/lib/install-schedule-assign')
    const { flushSchedulePush, sendDailySchedule } = await import('@/lib/schedule-notices')
    const oneAm = new Date('2026-11-13T06:00:00Z') // 1am New York
    db.tables.work_orders[0].scheduled_date = '2026-11-12'
    await assignInstallTrade(db.client, { orgId: ORG, schedulingUserId: '', by: { userId: null, subId: null }, now: oneAm }, { workOrderId: 'w1', subId: 's1', scheduledDate: '2026-11-13', kind: 'auto_roll', expect: { scheduledDate: '2026-11-12' } })
    for (const m of [5, 60, 240]) expect(await flushSchedulePush(db.client, ORG, new Date(oneAm.getTime() + m * 60_000))).toEqual({ sent: 0 })
    expect(db.tables.notifications).toHaveLength(0)
    const sixAm = new Date('2026-11-13T11:00:00Z')
    expect(await sendDailySchedule(db.client, ORG, sixAm)).toEqual({ sent: 1 })
    expect(db.tables.notifications).toEqual([expect.objectContaining({ recipient_user_id: 'lead', title: 'Today: 1 job', body: '1 job on your schedule. 1 job changed overnight.' })])
    expect(await flushSchedulePush(db.client, ORG, new Date(sixAm.getTime() + 60_000))).toEqual({ sent: 0 })
    expect(db.tables.notifications).toHaveLength(1)
  })
  it('inPushQuietHours wraps midnight and can be off', async () => {
    const { inPushQuietHours } = await import('@/lib/crew-day')
    expect([20, 21, 23, 0, 5, 6].map((h) => inPushQuietHours(h, 21, 6))).toEqual([false, true, true, true, true, false])
    expect(inPushQuietHours(23, -1, 6)).toBe(false)
    const { parsePushQuietHour } = await import('@/lib/crew-day')
    expect([parsePushQuietHour(-1, { allowOff: true }), parsePushQuietHour(-1), parsePushQuietHour(24), parsePushQuietHour(22)]).toEqual([-1, null, null, 22])
  })
})
