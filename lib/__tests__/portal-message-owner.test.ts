/** @jest-environment node */
/** A customer's portal message / text is emailed to the company inbox AND the owner of the deal the Customer File opens on. */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

process.env.SMTP_HOST = 'smtp.test'
const ORG = 'org-a'
const mails: Array<{ to: string; text: string }> = []
let failFor: string | null = null

jest.mock('@/lib/setter-email', () => ({
  getCrmEmailFrom: async () => 'Co <info@co.test>',
  getMailTransport: () => ({ sendMail: async (m: { to: string; text: string }) => { if (failFor && m.to === failFor) throw new Error('smtp down'); mails.push(m) } }),
}))
jest.mock('@/lib/company-links', () => ({ tryOrgAppUrl: async () => 'https://a.crm.test' }))

import { notifyCompanyOfPortalMessage } from '@/lib/portal/messages'

const user = (id: string, org: string, extra: Record<string, unknown> = {}) => ({ id, org_id: org, email: `${id}@co.test`, active: true, role: 'sales_rep', created_at: '2026-01-01', ...extra })
function run(seed: { deals?: Array<Record<string, unknown>>; users?: Array<Record<string, unknown>>; orgEmail?: string }, via: 'portal' | 'text' = 'portal') {
  const db = createFakeDb({
    orgs: [{ id: ORG, email: seed.orgEmail ?? 'inbox@co.test' }],
    customers: [{ id: 'c1', org_id: ORG, name: 'Jordan Miller', phone: '555-0101', email: 'jordan@x.test' }],
    opportunities: seed.deals ?? [],
    users: seed.users ?? [],
  })
  return notifyCompanyOfPortalMessage(db.client as never, ORG, 'c1', 'Is the crew still coming Friday?', via)
}
const deal = (id: string, owner: string | null, status: string, created: string, org = ORG) => ({ id, org_id: org, customer_id: 'c1', owner_user_id: owner, status, created_at: created })
const tos = () => mails.map((m) => m.to).sort()

beforeEach(() => { mails.length = 0; failFor = null; jest.spyOn(console, 'error').mockImplementation(() => undefined); jest.spyOn(console, 'warn').mockImplementation(() => undefined) })
afterEach(() => jest.restoreAllMocks())

describe('portal message goes to the inbox and the customer owner', () => {
  test('owner of the active deal gets it, and the inbox still does', async () => {
    await run({ deals: [deal('d-new', 'u-new', 'lead', '2026-12-05'), deal('d-act', 'u-act', 'in_progress', '2026-11-01')], users: [user('u-new', ORG), user('u-act', ORG)] })
    expect(tos()).toEqual(['inbox@co.test', 'u-act@co.test'])
    expect(mails[0].text).toContain('Is the crew still coming Friday?')
    expect(mails[0].text).toContain('https://a.crm.test/c/c1')
  })
  test('no active deal: the newest deal owner', async () => {
    await run({ deals: [deal('d1', 'u-old', 'lead', '2026-10-01'), deal('d2', 'u-new', 'lead', '2026-12-01')].reverse(), users: [user('u-old', ORG), user('u-new', ORG)] })
    expect(tos()).toEqual(['inbox@co.test', 'u-new@co.test'])
  })
  test('no deal or no owner: inbox only, as before', async () => {
    await run({})
    expect(tos()).toEqual(['inbox@co.test'])
    mails.length = 0
    await run({ deals: [deal('d1', null, 'in_progress', '2026-12-01')], users: [user('admin1', ORG, { role: 'admin' })] })
    expect(tos()).toEqual(['inbox@co.test'])
  })
  test('inactive owner, or a user of another company: inbox only (no admin fallback)', async () => {
    await run({ deals: [deal('d1', 'u-off', 'in_progress', '2026-12-01')], users: [user('u-off', ORG, { active: false }), user('admin1', ORG, { role: 'admin' })] })
    expect(tos()).toEqual(['inbox@co.test'])
    mails.length = 0
    await run({ deals: [deal('d1', 'u-other', 'in_progress', '2026-12-01')], users: [user('u-other', 'org-b'), user('admin1', ORG, { role: 'admin' })] })
    expect(tos()).toEqual(['inbox@co.test'])
  })
  test("another company's deal is never read", async () => {
    await run({ deals: [deal('d1', 'u-a', 'in_progress', '2026-12-01', 'org-b')], users: [user('u-a', ORG)] })
    expect(tos()).toEqual(['inbox@co.test'])
  })
  test('a field-role owner (canvasser, setter, custom field role) is never emailed: inbox only', async () => {
    await run({ deals: [deal('d1', 'u-can', 'in_progress', '2026-12-01')], users: [user('u-can', ORG, { role: 'canvasser' })] })
    expect(tos()).toEqual(['inbox@co.test'])
    mails.length = 0
    await run({ deals: [deal('d1', 'u-set', 'in_progress', '2026-12-01')], users: [user('u-set', ORG, { role: 'setter' })] })
    expect(tos()).toEqual(['inbox@co.test'])
  })
  test('owner email equals the inbox (any case): sent once', async () => {
    await run({ orgEmail: 'U-Act@co.test', deals: [deal('d1', 'u-act', 'in_progress', '2026-12-01')], users: [user('u-act', ORG)] })
    expect(mails).toHaveLength(1)
  })
  test('texts follow the same rule', async () => {
    await run({ deals: [deal('d1', 'u-act', 'in_progress', '2026-12-01')], users: [user('u-act', ORG)] }, 'text')
    expect(tos()).toEqual(['inbox@co.test', 'u-act@co.test'])
    expect(mails[0].text).toContain('sent a text message')
  })
  test('one failing address never blocks the other and nothing throws', async () => {
    failFor = 'inbox@co.test'
    await expect(run({ deals: [deal('d1', 'u-act', 'in_progress', '2026-12-01')], users: [user('u-act', ORG)] })).resolves.toBeUndefined()
    expect(tos()).toEqual(['u-act@co.test'])
  })
  test('no company inbox but an owner: the owner still hears', async () => {
    await run({ orgEmail: '', deals: [deal('d1', 'u-act', 'in_progress', '2026-12-01')], users: [user('u-act', ORG)] })
    expect(tos()).toEqual(['u-act@co.test'])
  })
})
