/** @jest-environment node */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = 'org-precision'
const OTHER = 'org-other'
process.env.DEPLOYMENT_ORG_ID = ORG
process.env.CUSTOMER_MESSAGE_LINK_SECRET = 'test-link-secret-0123456789'

type Sent = { to: string; subject: string; text: string; unsubscribe: string | null; from: { name: string; address: string }; messageId: string }
const sends: Sent[] = []
const attemptsSeen: Sent[] = []
let nextSend: () => { ok: true; providerId: string } | { ok: false; permanent: boolean; unknown?: boolean; error: string } = () => ({ ok: true, providerId: 'm' })

jest.mock('@/lib/customer-message-channels', () => {
  const actual = jest.requireActual('@/lib/customer-message-channels')
  const fake = {
    channel: 'email',
    available: () => true,
    addressFor: actual.emailChannel.addressFor,
    send: async (to: string, m: { subject: string; text: string }, o: { unsubscribeUrl: string | null; from: { name: string; address: string }; messageId: string }) => {
      const out = nextSend()
      const rec = { to, subject: m.subject, text: m.text, unsubscribe: o.unsubscribeUrl, from: o.from, messageId: o.messageId }
      attemptsSeen.push(rec)
      if (out.ok) sends.push(rec)
      return out
    },
  }
  return { ...actual, channelSender: () => fake }
})
jest.mock('@/lib/company-links', () => ({ tryOrgAppUrl: jest.fn(async () => 'https://precision.example.com') }))
jest.mock('@/lib/files/files-object', () => ({
  orgLogoHref: () => null,
  signFilesObject: async (_a: unknown, p: string) => `https://storage.test/${p}`,
}))
const online = { ready: false, settings: { autopay: false } }
jest.mock('@/lib/online-payments/accounts', () => ({ loadOnlinePayments: jest.fn(async () => online) }))
jest.mock('@/lib/online-payments/links', () => ({ createPaymentLink: jest.fn(async () => ({ id: 'l1', url: 'https://precision.example.com/pay/tok', expiresAt: '' })) }))
let card: { autopay: boolean } | null = null
jest.mock('@/lib/online-payments/cards', () => ({ loadCardOnFile: jest.fn(async () => card) }))

import { runCustomerMessagesForOrg, type MessageRow } from '@/lib/customer-messages-db'
import { anyMessageOn, readCustomerMessageSettings, parseCustomerMessageSettingsPatch } from '@/lib/customer-messages'

type Row = Record<string, unknown>
/** JS mirror of SQL customer_message_claim (migration 202611120050) — the real one also takes a per-address advisory lock. */
function fakeClaim(a: Record<string, unknown>, t: Record<string, Row[]>) {
  const rows = t.customer_messages
  const row = rows.find((r) => r.id === a.p_id && r.org_id === a.p_org && r.status === a.p_from_status && r.attempts === a.p_attempts)
  if (!row) return 'not_claimed'
  const n = rows.filter(
    (r) =>
      r.org_id === a.p_org &&
      r.to_address === a.p_to &&
      r.id !== a.p_id &&
      String(r.sent_at ?? r.claimed_at ?? r.created_at ?? '') >= String(a.p_since) &&
      (r.status === 'sent' || r.status === 'sending' || (r.status === 'failed' && Number(r.attempts) < 3))
  ).length
  if (n >= Number(a.p_max)) {
    Object.assign(row, { status: 'skipped', skip_reason: 'daily_limit', to_address: a.p_to })
    return 'capped'
  }
  Object.assign(row, { status: 'sending', claimed_at: a.p_now, attempts: Number(a.p_attempts) + 1, to_address: a.p_to, link_token_hash: a.p_token_hash })
  return 'claimed'
}


/** Insurance claim updates by email: owner-switched, only when the insurance switch is on, once per job per stage, never from the migration's seed rows. */

const ORG_ID = ORG
const NOW = new Date('2026-11-11T14:30:00Z') // 9:30 AM New York
type R = Record<string, unknown>

function db(opts: { messages?: Record<string, unknown>; insurance?: boolean; log?: R[]; job?: R } = {}) {
  const features: Record<string, unknown> = { customerMessages: true, insurance: opts.insurance !== false }
  return createFakeDb(
    {
      orgs: [{ id: ORG_ID, name: 'Precision Roofing', address: '12 Main St\nCrawfordville, FL 32327', phone: '8505550100', email: 'office@precision.test', timezone: 'America/New_York', logo_url: null, settings: { features, customerMessages: opts.messages ?? { claimAcvReceived: true }, brand: { website: 'precision.test' } } }],
      users: [],
      customers: [{ id: 'c1', org_id: ORG_ID, name: 'Jane Smith', email: 'jane@example.com', messages_off_at: null, messages_off_by: null }],
      production_jobs: [{ id: 'j1', org_id: ORG_ID, customer_id: 'c1', status: 'scheduled', job_source: 'insurance', insurance_stage: 'acv_received', ...(opts.job ?? {}) }],
      job_insurance_stage_log: opts.log ?? [{ id: 'l1', org_id: ORG_ID, job_id: 'j1', from_stage: 'claim_approved', to_stage: 'acv_received', entered_at: '2026-11-10T15:00:00Z', source: 'trigger' }],
      customer_messages: [],
      customer_message_suppressions: [],
      work_orders: [], properties: [], service_plans: [], photos: [], proposals: [], opportunities: [], order_form_contracts: [], job_invoices: [], job_invoice_items: [], invoice_payments: [], online_payments: [],
    },
    { unique: { customer_messages: [['org_id', 'message_key']], customer_message_suppressions: [['org_id', 'channel', 'address']] }, rpc: { customer_message_claim: fakeClaim } }
  )
}
const rowsOf = (d: ReturnType<typeof db>) => d.tables.customer_messages as unknown as MessageRow[]
const run = (d: ReturnType<typeof db>) => runCustomerMessagesForOrg(d.client as never, ORG_ID, NOW)

beforeEach(() => { sends.length = 0; attemptsSeen.length = 0; nextSend = () => ({ ok: true, providerId: 'm' }) })

describe('claim update emails', () => {
  it('sends one plain email when the stage was just entered, and never twice', async () => {
    const d = db()
    await run(d)
    expect(sends).toHaveLength(1)
    expect(sends[0].to).toBe('jane@example.com')
    expect(sends[0].subject).toMatch(/first payment/i)
    expect(sends[0].text).not.toMatch(/\$|\d,\d{3}|deductible|note/i)
    await run(d)
    await run(d)
    expect(sends).toHaveLength(1)
    expect(rowsOf(d).filter((r) => r.kind === 'claim_acv_received')).toHaveLength(1)
  })
  it('does nothing while its own switch is off, or the insurance switch is off', async () => {
    const off = db({ messages: { claimAcvReceived: false, visitReminder: true } })
    await run(off)
    expect(rowsOf(off)).toHaveLength(0)
    const noFeature = db({ insurance: false })
    await run(noFeature)
    expect(rowsOf(noFeature)).toHaveLength(0)
    expect(sends).toHaveLength(0)
  })
  it('ignores seed rows (turning a switch on never mails old jobs) and old entries', async () => {
    const seedOnly = db({ log: [{ id: 'l1', org_id: ORG_ID, job_id: 'j1', from_stage: null, to_stage: 'acv_received', entered_at: '2026-11-10T15:00:00Z', source: 'seed' }] })
    await run(seedOnly)
    const old = db({ log: [{ id: 'l1', org_id: ORG_ID, job_id: 'j1', from_stage: null, to_stage: 'acv_received', entered_at: '2026-10-01T15:00:00Z', source: 'trigger' }] })
    await run(old)
    expect(rowsOf(seedOnly)).toHaveLength(0)
    expect(rowsOf(old)).toHaveLength(0)
  })
  it('cancels when the stage was corrected back, the job is cancelled, or the customer opted out', async () => {
    const back = db({ job: { insurance_stage: 'claim_approved' } })
    await run(back)
    const cancelled = db({ job: { status: 'cancelled' } })
    await run(cancelled)
    const optOut = db()
    ;(optOut.tables.customers as R[])[0].messages_off_at = '2026-11-01T00:00:00Z'
    await run(optOut)
    expect(sends).toHaveLength(0)
    expect(rowsOf(back)[0]?.status).toBe('cancelled')
    expect(rowsOf(cancelled)[0]?.status).toBe('cancelled')
    expect(rowsOf(optOut)[0]?.status).toBe('skipped')
  })
  it('does not read another company’s claims', async () => {
    const d = db({ log: [{ id: 'l1', org_id: OTHER, job_id: 'jx', from_stage: null, to_stage: 'acv_received', entered_at: '2026-11-10T15:00:00Z', source: 'trigger' }] })
    await run(d)
    expect(rowsOf(d)).toHaveLength(0)
  })
  it('sends the depreciation message from its own switch', async () => {
    const d = db({ messages: { claimDepreciationFiled: true }, job: { insurance_stage: 'depreciation_filed' }, log: [{ id: 'l1', org_id: ORG_ID, job_id: 'j1', from_stage: 'job_complete', to_stage: 'depreciation_filed', entered_at: '2026-11-11T12:00:00Z', source: 'trigger' }] })
    await run(d)
    expect(sends).toHaveLength(1)
    expect(sends[0].subject).toMatch(/remaining payment/i)
  })
})

describe('claim update settings (ARX unchanged)', () => {
  it('are off by default and change nothing for a company that never sets them', () => {
    const s = readCustomerMessageSettings({})
    expect(s.claimAcvReceived).toBe(false)
    expect(s.claimDepreciationFiled).toBe(false)
    expect(anyMessageOn(s)).toBe(false)
    expect(anyMessageOn(readCustomerMessageSettings({ claimAcvReceived: true }), 'email')).toBe(true)
    expect(anyMessageOn(readCustomerMessageSettings({ claimAcvReceived: true }), 'sms')).toBe(false)
  })
  it('save only as on/off', () => {
    expect(parseCustomerMessageSettingsPatch({ customerMessages: { claimAcvReceived: true } })).toEqual({ set: { claimAcvReceived: true } })
    expect('error' in parseCustomerMessageSettingsPatch({ customerMessages: { claimAcvReceived: 'yes' } })).toBe(true)
  })
})
