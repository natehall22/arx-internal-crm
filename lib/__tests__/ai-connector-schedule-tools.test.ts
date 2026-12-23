/** @jest-environment node */
/**
 * AI connector scheduling tools (owner decision 2026-12-18): each prepares only, saves through the SCREEN's writer
 * (createOneOffVisit / assignInstallTradeAsStaff / applyVisitAction 'assign'), says plainly which invites and customer messages
 * follow, uses the company's calendar day (March + November DST cases) and refuses past days, other companies' and inactive crews.
 */
import { randomUUID } from 'crypto'

import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { ToolError, type ToolContext } from '@/lib/ai-connector/tools/types'

let mockFieldRole = false
jest.mock('@/lib/threads/viewer', () => ({ resolveThreadViewer: async () => ({}) }))
jest.mock('@/lib/threads/visibility', () => ({ ...jest.requireActual('@/lib/threads/visibility'), isFieldRole: () => mockFieldRole }))
let mockPlanAccess = { feature: true, edit: true, view: true, prices: true }
jest.mock('@/lib/service-plans-access', () => ({ resolveServicePlanAccess: async () => mockPlanAccess }))
let mockOutlook: { kinds: Array<{ kind: string; channels: string[] }>; reminderDays: number } = { kinds: [], reminderDays: 0 }
const mockOutlookCalls: unknown[][] = []
jest.mock('@/lib/customer-messages-db', () => ({ visitMessageOutlook: async (...a: unknown[]) => (mockOutlookCalls.push(a), mockOutlook) }))
jest.mock('@/lib/org-trades', () => ({
  ...jest.requireActual('@/lib/org-trades'),
  loadOrgTrades: async () => [
    { slug: 'gutters', label: 'Gutter cleaning', active: true, sort: 1 },
    { slug: 'roofing', label: 'Roofing', active: true, sort: 0 },
    { slug: 'old', label: 'Old', active: false, sort: 2 },
  ],
}))
jest.mock('@/lib/category-scope', () => ({ ...jest.requireActual('@/lib/category-scope'), customerHiddenFrom: async () => false, recordHiddenFrom: async () => false }))
let mockAssignRefused: unknown = null
const mockAssign = jest.fn(async (..._a: unknown[]) => ({ status: 200, body: { calendar: 'synced', subNotified: true } }))
jest.mock('@/lib/install-schedule-assign', () => ({ staffAssignRefusal: async () => mockAssignRefused, assignInstallTradeAsStaff: (...a: unknown[]) => mockAssign(...a) }))
let mockTrade: Record<string, unknown> | null = null
jest.mock('@/lib/job-trade-calendar', () => ({ loadTradeWithJob: async () => mockTrade }))
const mockOneOff = jest.fn(async (..._a: unknown[]) => ({ ok: true, visitId: 'v-new', workOrderNumber: 'V-100', date: '2027-03-14' }))
const mockVisitAction = jest.fn(async (..._a: unknown[]) => ({ ok: true }))
let mockVisit: Record<string, unknown> | null = null
jest.mock('@/lib/service-plans-db', () => ({
  createOneOffVisit: (...a: unknown[]) => mockOneOff(...a),
  applyVisitAction: (...a: unknown[]) => mockVisitAction(...a),
  loadVisitsPage: async () => ({ visits: mockVisit ? [mockVisit] : [], total: mockVisit ? 1 : 0 }),
}))

import { assignVisitCrew, bookOneOffVisit, companyToday, dayWords, oneOffKeyOf, scheduleJobCrew, visitMessageWarnings } from '@/lib/ai-connector/tools/schedule'
import { HALF_DAY_STARTS } from '@/lib/job-trades'
import { previewHash } from '@/lib/ai-connector/changes'

const ORG = 'org-a'
const OTHER = 'org-b'
const CUST = randomUUID()
const PROP = randomUUID()
const CREW = randomUUID()
const CREW2 = randomUUID()
const GONE_CREW = randomUUID()
const B_CREW = randomUUID()
const WO = randomUUID()
const JOB = randomUUID()
const VISIT = randomUUID()

// 2027 DST: starts Sun Mar 14, ends Sun Nov 7 (America/New_York). 11:30 PM local on those days is already the next day in UTC.
const MARCH_EVENING = Date.UTC(2027, 2, 15, 3, 30) // 2027-03-14 23:30 EDT
const NOV_EVENING = Date.UTC(2027, 10, 8, 4, 30) // 2027-11-07 23:30 EST

function mkCtx(over: Partial<ToolContext> = {}, settings: Record<string, unknown> = {}): ToolContext {
  const db = createFakeDb({
    orgs: [{ id: ORG, timezone: 'America/New_York', settings }],
    customers: [{ id: CUST, org_id: ORG, name: 'Dana Customer' }],
    properties: [{ id: PROP, org_id: ORG, customer_id: CUST, label: 'Home', address_text: '1 Main St', active: true }],
    sub_contractors: [
      { id: CREW, org_id: ORG, company_name: 'Green Crew', active: true, scheduling_email: 'green@crew.test' },
      { id: CREW2, org_id: ORG, company_name: 'Blue Crew', active: true, scheduling_email: null },
      { id: GONE_CREW, org_id: ORG, company_name: 'Old Crew', active: false },
      { id: B_CREW, org_id: OTHER, company_name: 'Other Company Crew', active: true },
    ],
    work_orders: [],
  })
  return { admin: db.client, profile: { id: 'u1', org_id: ORG, role: 'operations' } as never, userId: 'u1', orgId: ORG, clientName: 'Claude', now: MARCH_EVENING, ...over }
}
const fail = async (p: Promise<unknown>) => {
  try {
    await p
    return null
  } catch (e) {
    return e as ToolError
  }
}

beforeEach(() => {
  mockFieldRole = false
  mockPlanAccess = { feature: true, edit: true, view: true, prices: true }
  mockOutlook = { kinds: [], reminderDays: 0 }
  mockOutlookCalls.length = 0
  mockAssignRefused = null
  mockAssign.mockClear()
  mockOneOff.mockClear()
  mockVisitAction.mockClear()
  mockTrade = {
    trade: { id: WO, org_id: ORG, job_id: JOB, trade: 'roofing', status: 'scheduled', assigned_sub_id: CREW2, scheduled_date: '2027-03-20', install_days: 1, scheduled_time_start: null, crew_link_token: 'tok' },
    job: { id: JOB, org_id: ORG, job_number: '27-0001', address_text: '1 Main St', status: 'scheduled', cancelled_at: null },
  }
  mockVisit = { id: VISIT, status: 'scheduled', scheduledDate: '2027-03-16', workOrderNumber: 'V-9', planName: 'Mowing', customerName: 'Dana', customerId: CUST, address: '1 Main St', subId: CREW2, subName: 'Blue Crew', userId: null }
})

describe('the company calendar day (time zone + DST)', () => {
  it('March: 11:30 PM on the day DST starts is still that day for the company, not the UTC next day', async () => {
    expect(await companyToday(mkCtx({ now: MARCH_EVENING }))).toBe('2027-03-14')
    expect(dayWords('2027-03-14')).toBe('Sun, Mar 14, 2027')
  })
  it('November: 11:30 PM on the day DST ends is still that day for the company', async () => {
    expect(await companyToday(mkCtx({ now: NOV_EVENING }))).toBe('2027-11-07')
    expect(dayWords('2027-11-07')).toBe('Sun, Nov 7, 2027')
  })
  it('March: a one-off visit on the company\'s today is accepted, the day before is refused as past', async () => {
    const ctx = mkCtx({ now: MARCH_EVENING })
    await expect(bookOneOffVisit.write.prepare(ctx, { customer_id: CUST, work_type: 'gutters', date: '2027-03-14' })).resolves.toBeTruthy()
    expect((await fail(bookOneOffVisit.write.prepare(ctx, { customer_id: CUST, work_type: 'gutters', date: '2027-03-13' })))?.reason).toBe('in_past')
  })
  it('November: a job crew booked on the company\'s today is accepted, the day before is refused as past', async () => {
    const ctx = mkCtx({ now: NOV_EVENING })
    await expect(scheduleJobCrew.write.prepare(ctx, { work_order_id: WO, crew_id: CREW, date: '2027-11-07' })).resolves.toBeTruthy()
    expect((await fail(scheduleJobCrew.write.prepare(ctx, { work_order_id: WO, crew_id: CREW, date: '2027-11-06' })))?.reason).toBe('in_past')
  })
})

describe('book_one_off_visit → createOneOffVisit (the one-off visit sheet)', () => {
  it('words the messages from the sender\'s own checks for THIS customer (visitMessageOutlook), never from raw switches', async () => {
    mockOutlook = { kinds: [{ kind: 'visit_reminder', channels: ['email', 'sms'] }, { kind: 'visit_on_the_way', channels: ['email'] }], reminderDays: 2 }
    const p = await bookOneOffVisit.write.prepare(mkCtx(), { customer_id: CUST, work_type: 'gutters', date: '2027-03-20', crew_id: CREW })
    expect(mockOutlookCalls[0].slice(1, 3)).toEqual([ORG, CUST])
    const w = p.warnings!.join(' ')
    expect(w).toMatch(/The company's visit reminder is on for this customer: it goes by email and text 2 days before the visit\./)
    expect(w).toMatch(/"on the way" message by email/)
    expect(w).not.toMatch(/right away|WILL/)
    expect(w).toMatch(/Green Crew's day list/)
  })
  it('a visit for today says the same-day reminder only goes before 11 AM', async () => {
    mockOutlook = { kinds: [{ kind: 'visit_reminder', channels: ['email'] }], reminderDays: 1 }
    const p = await bookOneOffVisit.write.prepare(mkCtx(), { customer_id: CUST, work_type: 'gutters', date: '2027-03-14' })
    expect(p.warnings!.join(' ')).toMatch(/1 day before the visit \(a visit for today gets one only if it goes out before 11 AM\)/)
  })
  it('visitMessageWarnings: nothing the sender would send = "No message is sent to the customer"; done is worded too', () => {
    expect(visitMessageWarnings({ kinds: [], reminderDays: 3 })).toEqual(['No message is sent to the customer.'])
    expect(visitMessageWarnings({ kinds: [{ kind: 'visit_done', channels: ['sms'] }], reminderDays: 3 })).toEqual(['The customer gets the "done" message by text when the crew marks the visit done.'])
  })
  it('says no customer message when the sender would send nothing', async () => {
    const p = await bookOneOffVisit.write.prepare(mkCtx(), { customer_id: CUST, work_type: 'gutters', date: '2027-03-20' })
    expect(p.warnings!.join(' ')).toMatch(/No message is sent to the customer/)
  })
  it('saves through the screen writer with a double-submit key made from the change id (writer regex), the only property and the crew', async () => {
    const out = await bookOneOffVisit.write.apply(mkCtx(), bookOneOffVisit.schema.parse({ customer_id: CUST, work_type: 'gutters', date: '2027-03-14', crew_id: CREW, name: 'Gutter <b>cleaning</b>' }), 'c0ffee00-0000-4000-8000-000000000001')
    const [, org, user, cust, body] = mockOneOff.mock.calls[0] as [unknown, string, string, string, Record<string, unknown>]
    expect([org, user, cust]).toEqual([ORG, 'u1', CUST])
    expect(body).toEqual({ property_id: PROP, trade: 'gutters', date: '2027-03-14', name: 'Gutter cleaning', sub_id: CREW, idempotency_key: oneOffKeyOf('c0ffee00-0000-4000-8000-000000000001') })
    expect(String(body.idempotency_key)).toMatch(/^[A-Za-z0-9_-]{8,80}$/)
    expect(out.summary).toMatch(/V-100/)
    expect(bookOneOffVisit.write.idempotent).toBe(true)
  })
  it('refuses another company\'s crew, an inactive crew, an unknown work type, a day past 6 weeks; field roles and people without visit editing', async () => {
    const ctx = mkCtx()
    const base = { customer_id: CUST, work_type: 'gutters', date: '2027-03-20' }
    expect((await fail(bookOneOffVisit.write.prepare(ctx, { ...base, crew_id: B_CREW })))?.reason).toBe('crew_not_active')
    expect((await fail(bookOneOffVisit.write.prepare(ctx, { ...base, crew_id: GONE_CREW })))?.reason).toBe('crew_not_active')
    expect((await fail(bookOneOffVisit.write.prepare(ctx, { ...base, work_type: 'old' })))?.reason).toBe('bad_work_type')
    expect((await fail(bookOneOffVisit.write.prepare(ctx, { ...base, date: '2027-05-30' })))?.reason).toBe('too_far')
    expect((await fail(bookOneOffVisit.write.prepare(ctx, { ...base, property_id: randomUUID() })))?.reason).toBe('bad_property')
    mockFieldRole = true
    expect((await fail(bookOneOffVisit.write.prepare(ctx, base)))?.code).toBe('denied')
    mockFieldRole = false
    mockPlanAccess = { ...mockPlanAccess, edit: false }
    expect((await fail(bookOneOffVisit.write.prepare(ctx, base)))?.code).toBe('denied')
    expect(mockOneOff).not.toHaveBeenCalled()
  })
  it('rejects unknown keys (strict) and a customer of another company is not found', async () => {
    expect(bookOneOffVisit.schema.safeParse({ customer_id: CUST, work_type: 'gutters', date: '2027-03-20', price: 50 }).success).toBe(false)
    expect((await fail(bookOneOffVisit.write.prepare(mkCtx(), { customer_id: randomUUID(), work_type: 'gutters', date: '2027-03-20' })))?.code).toBe('not_found')
  })
})

describe('schedule_job_crew → assignInstallTradeAsStaff (/ops/schedule)', () => {
  it('the preview says nobody is emailed or texted now, names the old crew coming off, the new photo link, and no customer message', async () => {
    const p = await scheduleJobCrew.write.prepare(mkCtx(), { work_order_id: WO, crew_id: CREW, date: '2027-03-21' })
    const w = p.warnings!.join(' ')
    expect(w).toMatch(/Nobody is emailed or texted now\. If Green Crew uses the app/)
    expect(w).toMatch(/Blue Crew is taken off/)
    expect(w).toMatch(/new crew photo link/)
    expect(w).toMatch(/No message is sent to the customer/)
    expect(p.lines.find((l) => l.label === 'Now')?.value).toBe('Sat, Mar 20, 2027 · 1 day · Blue Crew')
  })
  it('a crew without the app is told only by Send schedule', async () => {
    ;(mockTrade!.trade as Record<string, unknown>).assigned_sub_id = CREW
    const p = await scheduleJobCrew.write.prepare(mkCtx(), { work_order_id: WO, crew_id: CREW2 })
    expect(p.warnings!.join(' ')).toMatch(/If Blue Crew uses the app.*tap Send schedule/)
  })
  it('saves through the staff door with exactly what was asked (no date = keep the day)', async () => {
    const out = await scheduleJobCrew.write.apply(mkCtx(), { work_order_id: WO, crew_id: CREW }, 'chg')
    const [, actor, input] = mockAssign.mock.calls[0] as [unknown, { userId: string }, Record<string, unknown>]
    expect(actor.userId).toBe('u1')
    expect(input).toEqual({ workOrderId: WO, subId: CREW, scheduledDate: null, installDays: null, scheduledTimeStart: null })
    expect(out.summary).toMatch(/nobody was emailed/)
  })
  it('while the quiet delay runs it says the calendar will update in a moment', async () => {
    mockAssign.mockResolvedValueOnce({ status: 200, body: { calendar: 'pending', quiet: true } } as never)
    const out = await scheduleJobCrew.write.apply(mkCtx(), { work_order_id: WO, crew_id: CREW }, 'chg')
    expect(out.summary).toMatch(/their calendar will update in a moment/)
  })
  it('a moved trade changes the preview, so an approval after someone else moved it is refused (changed_since_preview)', async () => {
    const before = previewHash(await scheduleJobCrew.write.prepare(mkCtx(), { work_order_id: WO, crew_id: CREW, date: '2027-03-21' }))
    ;(mockTrade!.trade as Record<string, unknown>).scheduled_date = '2027-03-19'
    const after = previewHash(await scheduleJobCrew.write.prepare(mkCtx(), { work_order_id: WO, crew_id: CREW, date: '2027-03-21' }))
    expect(after).not.toBe(before)
  })
  it('refuses: no change, a start time on a full day, a past current day without a new date, a cancelled job, a done trade, no job editing', async () => {
    const ctx = mkCtx()
    expect((await fail(scheduleJobCrew.write.prepare(ctx, { work_order_id: WO, crew_id: CREW2 })))?.reason).toBe('no_change')
    expect((await fail(scheduleJobCrew.write.prepare(ctx, { work_order_id: WO, crew_id: CREW, start_time: '09:00' } as never)))?.reason).toBe('time_needs_half_day')
    await expect(scheduleJobCrew.write.prepare(ctx, { work_order_id: WO, crew_id: CREW, length_days: 0.5, start_time: '09:00' } as never)).resolves.toBeTruthy()
    ;(mockTrade!.trade as Record<string, unknown>).scheduled_date = '2027-03-01'
    expect((await fail(scheduleJobCrew.write.prepare(ctx, { work_order_id: WO, crew_id: CREW })))?.reason).toBe('in_past')
    ;(mockTrade!.trade as Record<string, unknown>).status = 'completed'
    expect((await fail(scheduleJobCrew.write.prepare(ctx, { work_order_id: WO, crew_id: CREW, date: '2027-03-21' })))?.reason).toBe('trade_completed')
    ;(mockTrade!.job as Record<string, unknown>).cancelled_at = '2027-01-01'
    expect((await fail(scheduleJobCrew.write.prepare(ctx, { work_order_id: WO, crew_id: CREW, date: '2027-03-21' })))?.reason).toBe('job_cancelled')
    mockAssignRefused = { status: 403, body: { error: 'Forbidden' } }
    expect((await fail(scheduleJobCrew.write.prepare(ctx, { work_order_id: WO, crew_id: CREW, date: '2027-03-21' })))?.code).toBe('denied')
    mockAssignRefused = null
    mockTrade = null
    expect((await fail(scheduleJobCrew.write.prepare(ctx, { work_order_id: WO, crew_id: CREW, date: '2027-03-21' })))?.code).toBe('not_found')
    expect(mockAssign).not.toHaveBeenCalled()
  })
  it('start_time takes only the schedule screen\'s half-day starts (one list), shown as a clock time', async () => {
    expect(HALF_DAY_STARTS.map((o) => o.label)).toEqual(['7:00 AM', '8:00 AM', '9:00 AM', '10:00 AM', '12:00 PM', '1:00 PM'])
    for (const t of ['22:00', '08:30', '19:00']) expect(scheduleJobCrew.schema.safeParse({ work_order_id: WO, crew_id: CREW, length_days: 0.5, start_time: t }).success).toBe(false)
    const p = await scheduleJobCrew.write.prepare(mkCtx(), scheduleJobCrew.schema.parse({ work_order_id: WO, crew_id: CREW, length_days: 0.5, start_time: '13:00' }))
    expect(p.lines.find((l) => l.label === 'Length')?.value).toBe('Half a day, starting 1:00 PM')
  })
  it('an in-progress trade is refused (saving would put it back to scheduled); another status shows on the Now line', async () => {
    ;(mockTrade!.trade as Record<string, unknown>).status = 'in_progress'
    expect((await fail(scheduleJobCrew.write.prepare(mkCtx(), { work_order_id: WO, crew_id: CREW, date: '2027-03-21' })))?.reason).toBe('trade_in_progress')
    ;(mockTrade!.trade as Record<string, unknown>).status = 'pending'
    const p = await scheduleJobCrew.write.prepare(mkCtx(), { work_order_id: WO, crew_id: CREW, date: '2027-03-21' })
    expect(p.lines.find((l) => l.label === 'Now')?.value).toBe('Sat, Mar 20, 2027 · 1 day · Blue Crew (status: pending)')
  })
  it('a writer refusal on Approve is reported, not swallowed', async () => {
    mockAssign.mockResolvedValueOnce({ status: 400, body: { error: 'This job is cancelled' } } as never)
    expect((await fail(scheduleJobCrew.write.apply(mkCtx(), { work_order_id: WO, crew_id: CREW, date: '2027-03-21' }, 'chg')))?.message).toBe('This job is cancelled')
  })
})

describe('assign_visit_crew → applyVisitAction assign (Visits board)', () => {
  it('previews from → to with no customer message, then saves through the screen writer', async () => {
    const p = await assignVisitCrew.write.prepare(mkCtx(), { visit_id: VISIT, crew_id: CREW })
    expect(p.lines.find((l) => l.label === 'From')?.value).toBe('Blue Crew')
    expect(p.warnings!.join(' ')).toMatch(/No message is sent to the customer/)
    await assignVisitCrew.write.apply(mkCtx(), { visit_id: VISIT, crew_id: CREW }, 'chg')
    expect(mockVisitAction.mock.calls[0].slice(1)).toEqual([ORG, VISIT, { action: 'assign', subId: CREW }, { userId: 'u1', subId: null }])
  })
  it('refuses the same crew, a past visit, a person\'s visit, an inactive or other company\'s crew, and an unknown visit', async () => {
    const ctx = mkCtx()
    expect((await fail(assignVisitCrew.write.prepare(ctx, { visit_id: VISIT, crew_id: CREW2 })))?.reason).toBe('same_crew')
    expect((await fail(assignVisitCrew.write.prepare(ctx, { visit_id: VISIT, crew_id: B_CREW })))?.reason).toBe('crew_not_active')
    expect((await fail(assignVisitCrew.write.prepare(ctx, { visit_id: VISIT, crew_id: GONE_CREW })))?.reason).toBe('crew_not_active')
    mockVisit = { ...mockVisit!, scheduledDate: '2027-03-13' }
    expect((await fail(assignVisitCrew.write.prepare(ctx, { visit_id: VISIT, crew_id: CREW })))?.reason).toBe('in_past')
    mockVisit = { ...mockVisit!, scheduledDate: '2027-03-16', userId: 'u2' }
    expect((await fail(assignVisitCrew.write.prepare(ctx, { visit_id: VISIT, crew_id: CREW })))?.reason).toBe('person_visit')
    mockVisit = null
    expect((await fail(assignVisitCrew.write.prepare(ctx, { visit_id: VISIT, crew_id: CREW })))?.code).toBe('not_found')
    expect(mockVisitAction).not.toHaveBeenCalled()
  })
})
