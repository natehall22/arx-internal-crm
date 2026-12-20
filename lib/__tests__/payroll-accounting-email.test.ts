/** @jest-environment node */
jest.mock('jspdf', () => jest.requireActual('jspdf/dist/jspdf.node.min.js'))
jest.mock('@/lib/payroll-statement-email', () => ({ sendPayrollStatementEmail: jest.fn() }))
jest.mock('@/lib/financials-access', () => ({ financialsSwitchedOff: jest.fn(async () => false) }))
const sendMail = jest.fn()
const deferred: Array<Promise<unknown>> = []
jest.mock('@vercel/functions', () => ({ waitUntil: (p: Promise<unknown>) => { deferred.push(p) } }))
/** Wait for every send the approve hook handed to waitUntil. */
const flush = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setTimeout(r, 0)) // the hook loads waitUntil lazily: let it hand the send over
    while (deferred.length) await deferred.shift()
  }
}
jest.mock('@/lib/setter-email', () => ({
  ...jest.requireActual('@/lib/setter-email'),
  getMailTransport: jest.fn(() => ({ sendMail })),
  getCrmEmailFrom: jest.fn(async () => '"Green Lawn Co" <office@greenlawn.test>'),
}))

import { PDFDocument } from 'pdf-lib'

import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { fakePayrollRpcs } from '@/lib/test-helpers/fake-payroll-rpc'
import { approvePayWeek } from '@/lib/payroll-approve'
import { loadPayWeek } from '@/lib/payroll-pay-week'
import { formatPayrollMoney } from '@/lib/payroll-format'
import { mergeOrgSettings, mergeSettingsAt } from '@/lib/org-settings'
import { settingsForBrowser } from '@/lib/org-settings-browser'
import {
  ATTACH_ALL_CAP_BYTES,
  accountingBody,
  loadAccountingState,
  pickAttachmentMode,
  readAccountingRecipients,
  saveAccountingRecipients,
  sendApprovedPayToAccounting,
} from '@/lib/payroll-accounting-email'

const ORG = 'org1'
const OTHER = 'org2'
const NOW = new Date('2026-10-22T20:00:00Z')
const BECKY = '11111111-1111-4111-8111-111111111111'
const OUTSIDER = '22222222-2222-4222-8222-222222222222'
const GONE = '33333333-3333-4333-8333-333333333333'

function build(opts: { recipients?: { userIds: string[]; emails: string[] } } = {}) {
  const plan = (id: string, pct: number) => ({ id, name: id, plan_type: 'percentage', base_percentage: pct, is_active: true, org_id: ORG })
  return createFakeDb(
    {
      orgs: [
        { id: ORG, name: 'Green Lawn Co', email: 'office@greenlawn.test', timezone: 'America/New_York', original_brand: false, settings: opts.recipients ? { payrollAccounting: opts.recipients } : {} },
        { id: OTHER, name: 'Other Co', settings: {} },
      ],
      payroll_periods: [],
      production_jobs: [{ id: 'j1', org_id: ORG, job_number: '26-0141', status: 'complete', address_text: '12 Elm St', sale_date: '2026-10-05', sale_amount: 20000, commission_comp_base: 20000, commission_pre_tax_subtotal: 20000, dealer_fee_amount: 0, salesperson_id: 'c1', project_id: 'pr1', completed_at: '2026-10-10T15:00:00Z' }],
      job_payments: [{ job_id: 'j1', amount_cents: 2000000, funding_status: 'cleared', paid_at: '2026-10-12', created_at: '2026-10-12T12:00:00Z' }],
      projects: [{ id: 'pr1', org_id: ORG, opportunity_id: 'o1' }],
      opportunities: [{ id: 'o1', org_id: ORG, owner_user_id: 'c1', setter_user_id: 's1' }],
      users: [
        { id: 'admin', org_id: ORG, full_name: 'Owner B', role: 'admin', active: true, is_super_admin: true },
        { id: 'ops', org_id: ORG, full_name: 'Office O', role: 'operations', active: true, is_super_admin: false },
        { id: 'c1', org_id: ORG, full_name: 'Jordan Vale', role: 'sales_rep', active: true },
        { id: 's1', org_id: ORG, full_name: 'Riley Moss', role: 'setter', active: true },
        { id: BECKY, org_id: ORG, full_name: 'Becky', email: 'becky@greenlawn.test', role: 'operations', active: true },
        { id: GONE, org_id: ORG, full_name: 'Gone G', email: 'gone@greenlawn.test', role: 'operations', active: false },
        { id: OUTSIDER, org_id: OTHER, full_name: 'Out Sider', email: 'out@other.test', role: 'admin', active: true },
      ],
      comp_plans: [plan('plan-closer', 7), plan('plan-setter', 5)],
      user_comp_plans: [
        { user_id: 'c1', org_id: ORG, comp_plan_id: 'plan-closer', effective_from: '2026-01-01', effective_to: null, override_percentage: null, hourly_rate_override: null },
        { user_id: 's1', org_id: ORG, comp_plan_id: 'plan-setter', effective_from: '2026-01-01', effective_to: null, override_percentage: null, hourly_rate_override: null },
      ],
      email_blast_sends: [],
    },
    {
      relations: { user_comp_plans: { comp_plans: { table: 'comp_plans', fk: 'comp_plan_id' } } },
      rpc: {
        ...fakePayrollRpcs,
        merge_org_settings: (args, tables) => {
          const org = tables.orgs.find((o) => o.id === args.p_org_id)
          if (org) org.settings = mergeSettingsAt(org.settings, args.p_path as string[], args.p_set as Record<string, unknown>, args.p_remove as string[])
          return null
        },
      },
      unique: { email_blast_sends: [['org_id', 'blast_type', 'send_date']] },
    }
  )
}

const BECKY_ONLY = { userIds: [BECKY], emails: [] as string[] }
const sends = (db: ReturnType<typeof build>) => (db.tables.email_blast_sends ?? []).filter((r) => String(r.blast_type).startsWith('pay_approved:'))
const audits = (db: ReturnType<typeof build>, kind: string) => (db.tables.email_blast_sends ?? []).map((r) => String(r.blast_type)).filter((t) => t.startsWith(`${kind}:`))

async function approve(db: ReturnType<typeof build>, opts: { wait?: boolean } = {}) {
  const week = await loadPayWeek(db.client, ORG, NOW)
  const res = await approvePayWeek(db.client, { orgId: ORG, actorUserId: 'admin', periodId: week.period.id, expectedTotal: week.totals.amount, now: NOW })
  if (opts.wait !== false) await flush()
  return { week, res }
}

beforeEach(() => {
  deferred.length = 0
  sendMail.mockReset()
  sendMail.mockResolvedValue({})
  process.env.SMTP_HOST = 'smtp.test'
})

describe('pay approved email to accounting', () => {
  it('approve sends exactly one email, after the commit, with the week total, each person, and landscape pay sheets', async () => {
    const db = build({ recipients: BECKY_ONLY })
    let statusAtSend: unknown = null
    sendMail.mockImplementation(async () => {
      statusAtSend = db.tables.payroll_periods[0].status
      return {}
    })
    const { week, res } = await approve(db)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.accounting).toEqual({ ok: true, status: 'pending' })
    expect(sendMail).toHaveBeenCalledTimes(1)
    expect(statusAtSend).toBe('locked')

    const mail = sendMail.mock.calls[0][0]
    expect(mail.to).toEqual(['becky@greenlawn.test'])
    expect(mail.subject).toMatch(/^Pay approved: [A-Z][a-z]{2} \d{1,2}, 2026 – [A-Z][a-z]{2} \d{1,2}, 2026$/)
    // Amounts are the payroll code's own: the week total and each person's total, which add up to it.
    expect(mail.text).toContain(`Total: ${formatPayrollMoney(res.total)} for 2 people`)
    expect(res.total).toBe(2400)
    expect(mail.text).toContain(`Jordan Vale: ${formatPayrollMoney(1400)}`)
    expect(mail.text).toContain(`Riley Moss: ${formatPayrollMoney(1000)}`)
    expect(mail.text).toContain('Owner B approved pay')
    expect(week.totals.amount).toBe(res.total)

    // One PDF per person + one combined, every page landscape.
    expect(mail.attachments.map((a: { filename: string }) => a.filename)).toHaveLength(3)
    let combinedPages = 0
    for (const a of mail.attachments as Array<{ filename: string; content: Buffer; contentType: string }>) {
      expect(a.contentType).toBe('application/pdf')
      const doc = await PDFDocument.load(a.content)
      for (const p of doc.getPages()) expect(p.getWidth()).toBeGreaterThan(p.getHeight())
      if (a.filename.startsWith('Pay_Sheets_All_')) combinedPages = doc.getPageCount()
    }
    expect(combinedPages).toBe(2)

    // The audit row (in the email ledger, no migration) names the send: who, how, result, how many addresses.
    expect(audits(db, 'pay_approved_audit')).toEqual([expect.stringMatching(new RegExp(`^pay_approved_audit:${week.period.id}:\\d+:admin:approve:sent:becky@greenlawn.test$`))])
    // One email to accounting only: nobody on the crew gets anything from this feature.
    expect(sendMail.mock.calls.flatMap((c) => c[0].to)).toEqual(['becky@greenlawn.test'])
    // The screen shows it.
    const state = await loadAccountingState(db.client, ORG, week.period.id, 'admin', new Date())
    expect(state).toMatchObject({ configured: true, toWords: 'Becky', status: 'sent' })
    expect(state?.atWords).toMatch(/\d:\d\d [AP]M/)
  })

  it('a mail failure never fails the approval; the screen shows "failed"; Resend sends once', async () => {
    const db = build({ recipients: BECKY_ONLY })
    sendMail.mockRejectedValueOnce(new Error('SMTP down'))
    const { week, res } = await approve(db)
    expect(res.ok).toBe(true)
    expect(db.tables.payroll_periods[0].status).toBe('locked')
    expect((await loadAccountingState(db.client, ORG, week.period.id, 'ops'))?.status).toBe('failed')

    const again = await sendApprovedPayToAccounting(db.client, { orgId: ORG, periodId: week.period.id, actorUserId: 'ops', trigger: 'manual' })
    expect(again).toMatchObject({ ok: true, status: 'sent' })
    expect(sendMail).toHaveBeenCalledTimes(2)
    expect((await loadAccountingState(db.client, ORG, week.period.id, 'ops'))?.status).toBe('sent')
  })

  it('a thrown error anywhere in the hook still approves', async () => {
    const db = build({ recipients: BECKY_ONLY })
    const client = db.client as unknown as { from: (t: string) => unknown }
    const orig = client.from.bind(client)
    client.from = (t: string) => {
      if (t === 'email_blast_sends') throw new Error('ledger exploded')
      return orig(t)
    }
    const { res } = await approve(db)
    expect(res.ok).toBe(true)
    expect(sendMail).not.toHaveBeenCalled()
  })

  it('double approve, a retry and Resend after success never send a second email', async () => {
    const db = build({ recipients: BECKY_ONLY })
    const { week, res } = await approve(db)
    expect(res.ok).toBe(true)
    const second = await approvePayWeek(db.client, { orgId: ORG, actorUserId: 'admin', periodId: week.period.id, expectedTotal: week.totals.amount, now: NOW })
    expect(second.ok).toBe(false)
    const [r1, r2] = await Promise.all([
      sendApprovedPayToAccounting(db.client, { orgId: ORG, periodId: week.period.id, actorUserId: 'ops', trigger: 'manual' }),
      sendApprovedPayToAccounting(db.client, { orgId: ORG, periodId: week.period.id, actorUserId: 'ops', trigger: 'manual' }),
    ])
    expect([r1, r2]).toEqual([{ ok: true, status: 'already_sent' }, { ok: true, status: 'already_sent' }])
    expect(sendMail).toHaveBeenCalledTimes(1)
    expect(sends(db)).toHaveLength(1)
  })

  it('two taps racing on a never-sent approved week send once', async () => {
    const db = build()
    const { week } = await approve(db) // nobody set: nothing sent at approve
    expect(sendMail).not.toHaveBeenCalled()
    expect(sends(db)).toHaveLength(0)
    await saveAccountingRecipients(db.client, { orgId: ORG, actorUserId: 'ops', userIds: [BECKY], emails: [] })
    const results = await Promise.all([1, 2].map(() => sendApprovedPayToAccounting(db.client, { orgId: ORG, periodId: week.period.id, actorUserId: 'ops', trigger: 'manual' })))
    expect(results.filter((r) => r.ok && r.status === 'sent')).toHaveLength(1)
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  it('the same week approved again (new approval) sends again, marked "Updated"', async () => {
    const db = build({ recipients: BECKY_ONLY })
    const { week } = await approve(db)
    // A reopen + re-approve gives the week a new approval time.
    db.tables.payroll_periods[0].locked_at = new Date(Date.now() + 60_000).toISOString()
    const r = await sendApprovedPayToAccounting(db.client, { orgId: ORG, periodId: week.period.id, actorUserId: 'admin', trigger: 'approve' })
    expect(r).toMatchObject({ ok: true, status: 'sent', updated: true })
    expect(sendMail).toHaveBeenCalledTimes(2)
    expect(sendMail.mock.calls[1][0].subject.startsWith('Updated pay approved: ')).toBe(true)
    expect(sendMail.mock.calls[1][0].text).toContain('This replaces the earlier')
  })

  it('Resend is limited to one per week per 10 minutes, and never re-sends a sent week', async () => {
    const db = build({ recipients: BECKY_ONLY })
    sendMail.mockRejectedValueOnce(new Error('down')) // the approve hook fails
    const { week } = await approve(db)
    const t0 = new Date()
    sendMail.mockRejectedValueOnce(new Error('still down'))
    expect(await sendApprovedPayToAccounting(db.client, { orgId: ORG, periodId: week.period.id, actorUserId: 'ops', trigger: 'manual', now: t0 })).toMatchObject({ ok: false, status: 502 })
    // A second tap right away is refused without touching the mail server.
    const t1 = new Date(t0.getTime() + 60_000)
    expect(await sendApprovedPayToAccounting(db.client, { orgId: ORG, periodId: week.period.id, actorUserId: 'ops', trigger: 'manual', now: t1 })).toMatchObject({ ok: false, status: 429, code: 'rate_limited' })
    expect(sendMail).toHaveBeenCalledTimes(2)
    const t2 = new Date(t0.getTime() + 11 * 60_000)
    expect(await sendApprovedPayToAccounting(db.client, { orgId: ORG, periodId: week.period.id, actorUserId: 'ops', trigger: 'manual', now: t2 })).toMatchObject({ ok: true, status: 'sent' })
    const t3 = new Date(t2.getTime() + 1000)
    expect(await sendApprovedPayToAccounting(db.client, { orgId: ORG, periodId: week.period.id, actorUserId: 'ops', trigger: 'manual', now: t3 })).toEqual({ ok: true, status: 'already_sent' })
    expect(sendMail).toHaveBeenCalledTimes(3)
  })

  it('approve answers at once; the email is sent behind it ("Sending…" until it lands)', async () => {
    const db = build({ recipients: BECKY_ONLY })
    let release: () => void = () => {}
    sendMail.mockImplementation(() => new Promise((r) => { release = () => r({}) }))
    const { week, res } = await approve(db, { wait: false })
    expect(res.ok && res.accounting).toEqual({ ok: true, status: 'pending' })
    for (let i = 0; i < 50 && sendMail.mock.calls.length === 0; i++) await new Promise((r) => setTimeout(r, 10))
    const soon = new Date(NOW.getTime() + 60_000)
    expect((await loadAccountingState(db.client, ORG, week.period.id, 'ops', soon))?.status).toBe('sending')
    // A Resend tap meanwhile does not send a second one.
    expect(await sendApprovedPayToAccounting(db.client, { orgId: ORG, periodId: week.period.id, actorUserId: 'ops', trigger: 'manual', now: soon })).toEqual({ ok: true, status: 'sending' })
    release()
    await flush()
    expect((await loadAccountingState(db.client, ORG, week.period.id, 'ops'))?.status).toBe('sent')
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  it('sent but the result could not be recorded: never shown as failed, never taken over inside 15 minutes', async () => {
    const db = build({ recipients: BECKY_ONLY })
    const client = db.client as unknown as { from: (t: string) => Record<string, unknown> }
    const orig = client.from.bind(client)
    let failUpdates = false
    client.from = (t: string) => {
      const b = orig(t)
      if (t === 'email_blast_sends' && failUpdates) {
        const down: Record<string, unknown> = { eq: () => down, then: (ok: (v: unknown) => unknown) => ok({ error: { message: 'down' } }) }
        b.update = () => down
      }
      return b
    }
    sendMail.mockImplementation(async () => { failUpdates = true; return {} })
    const { week } = await approve(db)
    failUpdates = false
    expect(sendMail).toHaveBeenCalledTimes(1)
    expect(audits(db, 'pay_approved_audit')[0]).toMatch(/:approve:sent_unrecorded:becky@greenlawn.test$/)
    const state = await loadAccountingState(db.client, ORG, week.period.id, 'ops', new Date(NOW.getTime() + 60_000))
    expect(state?.status).toBe('sending')
    expect(await sendApprovedPayToAccounting(db.client, { orgId: ORG, periodId: week.period.id, actorUserId: 'ops', trigger: 'manual', now: new Date(NOW.getTime() + 10 * 60_000) })).toEqual({ ok: true, status: 'sending' })
    expect(sendMail).toHaveBeenCalledTimes(1)
    expect((await loadAccountingState(db.client, ORG, week.period.id, 'ops', new Date(NOW.getTime() + 16 * 60_000)))?.status).toBe('unconfirmed')
  })

  it('the body lists everyone counted, $0 and carried balances included, so it adds up', () => {
    const week = {
      period: { weekStart: '2026-10-15', weekEnding: '2026-10-21', payDate: '2026-10-23' },
      totals: { amount: 1400, people: 1 },
      people: [
        { name: 'Jordan Vale', total: 1400, raw: 1400, lines: [{}] },
        { name: 'Riley Moss', total: 0, raw: -250, lines: [{}] },
        { name: 'Nobody', total: 0, raw: 0, lines: [] },
      ],
    } as never
    const text = accountingBody({ week, approverName: 'Owner', approvedAtWords: 'Thu', updated: false, attachments: 'all', companyName: 'Green Lawn Co' })
    expect(text).toContain(`Jordan Vale: ${formatPayrollMoney(1400)}`)
    expect(text).toContain(`Riley Moss: ${formatPayrollMoney(0)} (${formatPayrollMoney(-250)} carried to next week)`)
    expect(text).not.toContain('Nobody')
  })

  it('the screen state is for payroll admins only', async () => {
    const db = build({ recipients: BECKY_ONLY })
    const { week } = await approve(db)
    expect(await loadAccountingState(db.client, ORG, week.period.id, 's1')).toBeNull()
  })

  it('no one set = nothing sent and no ledger row', async () => {
    const db = build()
    const { res } = await approve(db)
    expect(res.ok).toBe(true)
    expect(sendMail).not.toHaveBeenCalled()
    expect(db.tables.email_blast_sends).toHaveLength(0)
  })

  it('an open week is refused', async () => {
    const db = build({ recipients: BECKY_ONLY })
    const week = await loadPayWeek(db.client, ORG, NOW)
    expect(await sendApprovedPayToAccounting(db.client, { orgId: ORG, periodId: week.period.id, actorUserId: 'ops', trigger: 'manual' })).toMatchObject({ ok: false, status: 409 })
  })

  it('a non-ARX company email carries no ARX words', async () => {
    const db = build({ recipients: { userIds: [BECKY], emails: ['books@cpa.test'] } })
    await approve(db)
    const mail = sendMail.mock.calls[0][0]
    const everything = [mail.from, mail.subject, mail.text, ...mail.attachments.map((a: { filename: string }) => a.filename), ...mail.attachments.map((a: { content: Buffer }) => a.content.toString('latin1'))].join('\n')
    expect(everything).not.toMatch(/ARX/i)
    expect(everything).not.toMatch(/Capitol/)
    expect(mail.text).toContain('Green Lawn Co')
    expect(mail.to).toEqual(['becky@greenlawn.test', 'books@cpa.test'])
  })
})

describe('who gets it (settings)', () => {
  it('saves people of this company and valid addresses; audits the change', async () => {
    const db = build()
    const r = await saveAccountingRecipients(db.client, { orgId: ORG, actorUserId: 'admin', userIds: [BECKY], emails: ['Books@CPA.test'] })
    expect(r).toEqual({ ok: true, recipients: { userIds: [BECKY], emails: ['books@cpa.test'] } })
    expect(readAccountingRecipients(db.tables.orgs[0].settings)).toEqual({ userIds: [BECKY], emails: ['books@cpa.test'] })
    expect(audits(db, 'pay_accounting_recipients')).toEqual([expect.stringMatching(/^pay_accounting_recipients:-:\d+:admin:settings:saved:becky@greenlawn.test,books@cpa.test$/)])
  })

  it('refuses people from another company, deactivated people and bad addresses', async () => {
    const db = build()
    expect(await saveAccountingRecipients(db.client, { orgId: ORG, actorUserId: 'ops', userIds: [OUTSIDER], emails: [] })).toMatchObject({ ok: false, status: 400 })
    expect(await saveAccountingRecipients(db.client, { orgId: ORG, actorUserId: 'ops', userIds: [GONE], emails: [] })).toMatchObject({ ok: false, status: 400 })
    expect(await saveAccountingRecipients(db.client, { orgId: ORG, actorUserId: 'admin', userIds: [], emails: ['not-an-email'] })).toMatchObject({ ok: false, status: 400 })
    expect(await saveAccountingRecipients(db.client, { orgId: ORG, actorUserId: 'admin', userIds: [], emails: ['a@b.test, c@d.test'] })).toMatchObject({ ok: false, status: 400 })
    expect(db.tables.orgs[0].settings).toEqual({})
  })

  it('only an owner adds an outside address; the office picks company people and may remove one; owners get one bell item', async () => {
    const db = build()
    expect(await saveAccountingRecipients(db.client, { orgId: ORG, actorUserId: 'ops', userIds: [], emails: ['books@cpa.test'] })).toMatchObject({ ok: false, status: 403 })
    expect(await saveAccountingRecipients(db.client, { orgId: ORG, actorUserId: 'ops', userIds: [BECKY], emails: [] })).toMatchObject({ ok: true })
    expect(db.tables.notifications).toEqual([expect.objectContaining({ recipient_user_id: 'admin', actor_user_id: 'ops', type: 'payroll_accounting_recipients', link_url: '/admin/payroll' })])
    expect(String(db.tables.notifications[0].body)).toContain('becky@greenlawn.test')
    expect(await saveAccountingRecipients(db.client, { orgId: ORG, actorUserId: 'admin', userIds: [BECKY], emails: ['books@cpa.test'] })).toMatchObject({ ok: true })
    expect(db.tables.notifications).toHaveLength(1) // the owner who changed it is not rung
    expect(await saveAccountingRecipients(db.client, { orgId: ORG, actorUserId: 'ops', userIds: [BECKY], emails: [] })).toMatchObject({ ok: true })
    expect(db.tables.notifications).toHaveLength(2)
    // Saving the same list again rings nobody.
    await saveAccountingRecipients(db.client, { orgId: ORG, actorUserId: 'ops', userIds: [BECKY], emails: [] })
    expect(db.tables.notifications).toHaveLength(2)
  })

  it('at most 5 people and addresses in all (one email, all in To)', async () => {
    const db = build()
    const five = ['a@x.test', 'b@x.test', 'c@x.test', 'd@x.test']
    expect(await saveAccountingRecipients(db.client, { orgId: ORG, actorUserId: 'admin', userIds: [BECKY], emails: five })).toMatchObject({ ok: true })
    expect(await saveAccountingRecipients(db.client, { orgId: ORG, actorUserId: 'admin', userIds: [BECKY], emails: [...five, 'e@x.test'] })).toMatchObject({ ok: false, status: 400 })
    // A hand-edited setting past the cap is read capped.
    expect(readAccountingRecipients({ payrollAccounting: { userIds: [BECKY], emails: [...five, 'e@x.test', 'f@x.test'] } }).emails).toEqual(five)
  })

  it('a non-payroll-admin can neither change who gets it nor send', async () => {
    const db = build({ recipients: BECKY_ONLY })
    expect(await saveAccountingRecipients(db.client, { orgId: ORG, actorUserId: 's1', userIds: [], emails: ['x@y.test'] })).toMatchObject({ ok: false, status: 403 })
    const { week } = await approve(db)
    expect(await sendApprovedPayToAccounting(db.client, { orgId: ORG, periodId: week.period.id, actorUserId: 's1', trigger: 'manual' })).toMatchObject({ ok: false, status: 403 })
    // Someone from another company is not found in this one.
    expect(await sendApprovedPayToAccounting(db.client, { orgId: ORG, periodId: week.period.id, actorUserId: OUTSIDER, trigger: 'manual' })).toMatchObject({ ok: false, status: 403 })
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  it('a person deactivated after being picked is skipped at send time', async () => {
    const db = build({ recipients: { userIds: [GONE], emails: [] } })
    const { res } = await approve(db)
    expect(res.ok).toBe(true)
    expect(sendMail).not.toHaveBeenCalled()
  })

  it('is never sent to browsers whole and never written at the top level', async () => {
    expect(settingsForBrowser({ payrollAccounting: { userIds: [BECKY], emails: [] }, other: 1 })).toEqual({ other: 1 })
    const db = build()
    expect((await mergeOrgSettings(db.client, ORG, { payrollAccounting: { userIds: [], emails: ['x@y.test'] } })).error).toMatch(/path \[payrollAccounting\]/)
  })
})

describe('attachment size', () => {
  it('more than 10 people: only the combined PDF, and the body says so', () => {
    expect(pickAttachmentMode(Array(10).fill(1000), 10_000)).toBe('all')
    expect(pickAttachmentMode(Array(11).fill(1000), 11_000)).toBe('combined')
    expect(pickAttachmentMode(Array(40).fill(1000), 20 * 1024 * 1024)).toBe('none')
    const week = { period: { weekStart: '2026-10-15', weekEnding: '2026-10-21', payDate: '2026-10-23' }, totals: { amount: 100, people: 11 }, people: [] } as never
    expect(accountingBody({ week, approverName: 'Owner', approvedAtWords: 'Thu', updated: false, attachments: 'combined', companyName: 'Green Lawn Co' })).toContain("one combined file with every person's pay sheet")
  })

  it('all sheets when small, combined only when large, none past the combined cap', () => {
    expect(pickAttachmentMode([1000, 1000], 2000)).toBe('all')
    expect(pickAttachmentMode([ATTACH_ALL_CAP_BYTES / 2, ATTACH_ALL_CAP_BYTES / 2], ATTACH_ALL_CAP_BYTES / 2)).toBe('combined')
    expect(pickAttachmentMode([1], 20 * 1024 * 1024)).toBe('none')
  })
})

describe('the approve routes hand the send to waitUntil in the same tick', () => {
  it('both routes import waitUntil statically and pass it to approvePayWeek', () => {
    const fs = jest.requireActual('fs') as typeof import('fs')
    for (const f of ['app/api/admin/payroll/pay-week/approve/route.ts', 'app/api/payroll/approve-link/route.ts']) {
      const src = fs.readFileSync(f, 'utf8')
      expect(src).toMatch(/^import \{ waitUntil \} from '@vercel\/functions'$/m)
      expect(src).toMatch(/approvePayWeek\([^)]*defer: waitUntil \}\)/)
    }
  })
})
