/** @jest-environment node */
/**
 * visitMessageOutlook: which of a visit's automatic messages a customer would get, by the sender's own checks (read-only).
 * The AI connector's scheduling preview words its customer-message lines from this, never from the raw switches.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

let mockFeatures: Record<string, boolean> = { customerMessages: true, texting: false }
jest.mock('@/lib/org-features', () => ({ ...jest.requireActual('@/lib/org-features'), loadOrgFeatures: async () => mockFeatures }))

import { visitMessageOutlook } from '@/lib/customer-messages-db'

const ORG = 'org-a'
const CUST = 'c1'
const ON = { visitReminder: true, visitReminderDays: 2, onTheWay: true, visitDone: false }

function world(o: { settings?: Record<string, unknown>; org?: Record<string, unknown>; customer?: Record<string, unknown>; suppressed?: string[] } = {}) {
  return createFakeDb({
    orgs: [{ id: ORG, name: 'Bravo Lawn', email: 'office@bravo.test', address: '1 Main St, Concord', settings: { customerMessages: o.settings ?? ON }, ...(o.org ?? {}) }],
    customers: [{ id: CUST, org_id: ORG, name: 'Dana', email: 'dana@home.test', phone: '7045550101', messages_off_at: null, message_overrides: null, ...(o.customer ?? {}) }],
    customer_message_suppressions: (o.suppressed ?? []).map((address) => ({ org_id: ORG, channel: 'email', address, reason: 'unsubscribed', created_at: '2026-01-01' })),
  }).client
}
const kinds = async (admin: ReturnType<typeof world>) => (await visitMessageOutlook(admin as never, ORG, CUST)).kinds.map((k) => `${k.kind}:${k.channels.join('+')}`)

beforeEach(() => {
  mockFeatures = { customerMessages: true, texting: false }
})

describe('visitMessageOutlook', () => {
  it('reminder and on-the-way by email for a customer with an email, with the reminder lead days', async () => {
    const admin = world()
    expect(await kinds(admin)).toEqual(['visit_reminder:email', 'visit_on_the_way:email'])
    expect((await visitMessageOutlook(admin as never, ORG, CUST)).reminderDays).toBe(2)
  })
  it('nothing when the company switch is off', async () => {
    mockFeatures = { customerMessages: false, texting: false }
    expect(await kinds(world())).toEqual([])
  })
  it('nothing for a customer who opted out, or with no email', async () => {
    expect(await kinds(world({ customer: { messages_off_at: '2026-10-01' } }))).toEqual([])
    expect(await kinds(world({ customer: { email: null } }))).toEqual([])
  })
  it('nothing by email when the company name / email / postal address is missing (the sender blocks it)', async () => {
    expect(await kinds(world({ org: { address: '' } }))).toEqual([])
  })
  it('a suppressed email address gets nothing', async () => {
    expect(await kinds(world({ suppressed: ['dana@home.test'] }))).toEqual([])
  })
  it('a customer who turned the reminder off still gets on-the-way', async () => {
    expect(await kinds(world({ customer: { message_overrides: { off: ['visit_reminder'] } } }))).toEqual(['visit_on_the_way:email'])
  })
  it('a message set to go by text needs texting on (and consent): with texting off nothing goes', async () => {
    expect(await kinds(world({ settings: { ...ON, visitReminderVia: 'text', onTheWay: false } }))).toEqual([])
  })
})
