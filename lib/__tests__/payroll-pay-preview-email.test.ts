/** @jest-environment node */
/**
 * Pay preview email (Nathan, 2026-12-22): one email per person per pay week with only their own pay + their pay sheet; idempotent per
 * version in the email ledger; a change sends "Updated pay preview"; no email → skipped and shown; From / brand per company; only
 * before approval; payroll admins and owners only; the owner's automatic weekly run.
 */
jest.mock('jspdf', () => jest.requireActual('jspdf/dist/jspdf.node.min.js'))
jest.mock('@/lib/payroll-statement-email', () => ({ sendPayrollStatementEmail: jest.fn() }))
jest.mock('@/lib/financials-access', () => ({ financialsSwitchedOff: jest.fn(async () => false) }))
jest.mock('@vercel/functions', () => ({ waitUntil: () => undefined }))
const sendMail = jest.fn()
let mockFrom = '"Green Lawn Co" <office@greenlawn.test>'
jest.mock('@/lib/setter-email', () => ({
  ...jest.requireActual('@/lib/setter-email'),
  getMailTransport: jest.fn(() => ({ sendMail })),
  getCrmEmailFrom: jest.fn(async () => mockFrom),
}))

import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { fakePayrollRpcs } from '@/lib/test-helpers/fake-payroll-rpc'
import { approvePayWeek } from '@/lib/payroll-approve'
import { loadPayWeek } from '@/lib/payroll-pay-week'
import { mergeOrgSettings, mergeSettingsAt } from '@/lib/org-settings'
import { settingsForBrowser } from '@/lib/org-settings-browser'
import { addPayEmail, loadPayPreviewState, runAutoPayPreviews, savePayPreviewSchedule, sendPayPreviews } from '@/lib/payroll-pay-preview-email'
import { buildPaySheet } from '@/lib/payroll-pay-sheet'
import { autoPreviewDue, payPreviewBody, payPreviewVersion, personPreviewStatus, previewLineLabel, readPayPreviewSchedule } from '@/lib/payroll-pay-preview'
import { paidTimeByDay } from '@/lib/time-tracking'

const ORG = 'org1'
const NOW = new Date('2026-10-22T20:00:00Z')
const BECKY = '11111111-1111-4111-8111-111111111111'

function build(opts: { recipients?: boolean; settings?: Record<string, unknown>; riley?: Record<string, unknown> } = {}) {
  const plan = (id: string, pct: number) => ({ id, name: id, plan_type: 'percentage', base_percentage: pct, is_active: true, org_id: ORG })
  return createFakeDb(
    {
      orgs: [{ id: ORG, name: 'Green Lawn Co', email: 'office@greenlawn.test', timezone: 'America/New_York', original_brand: false, settings: { ...(opts.recipients ? { payrollAccounting: { userIds: [BECKY], emails: [] } } : {}), ...(opts.settings ?? {}) } }],
      payroll_periods: [],
      production_jobs: [{ id: 'j1', org_id: ORG, job_number: '26-0141', status: 'complete', address_text: '12 Elm St', sale_date: '2026-10-05', sale_amount: 20000, commission_comp_base: 20000, commission_pre_tax_subtotal: 20000, dealer_fee_amount: 0, salesperson_id: 'c1', project_id: 'pr1', completed_at: '2026-10-10T15:00:00Z' }],
      job_payments: [{ job_id: 'j1', amount_cents: 2000000, funding_status: 'cleared', paid_at: '2026-10-12', created_at: '2026-10-12T12:00:00Z' }],
      projects: [{ id: 'pr1', org_id: ORG, opportunity_id: 'o1' }],
      opportunities: [{ id: 'o1', org_id: ORG, owner_user_id: 'c1', setter_user_id: 's1' }],
      users: [
        { id: 'admin', org_id: ORG, full_name: 'Owner B', role: 'admin', active: true, is_super_admin: true },
        { id: 'ops', org_id: ORG, full_name: 'Office O', role: 'operations', active: true, is_super_admin: false },
        { id: 'rep2', org_id: ORG, full_name: 'Field F', role: 'field_tech', active: true, is_super_admin: false },
        { id: 'c1', org_id: ORG, full_name: 'Jordan Vale', email: 'jordan@greenlawn.test', role: 'sales_rep', active: true },
        { id: 's1', org_id: ORG, full_name: 'Riley Moss', email: 'riley@home.test', role: 'setter', active: true, ...(opts.riley ?? {}) },
        { id: BECKY, org_id: ORG, full_name: 'Becky', email: 'becky@greenlawn.test', role: 'operations', active: true },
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

type Db = ReturnType<typeof build>
const periodOf = async (db: Db) => (await loadPayWeek(db.client, ORG, NOW)).period.id
const send = async (db: Db, over: Record<string, unknown> = {}) => sendPayPreviews(db.client, { orgId: ORG, periodId: await periodOf(db), actorUserId: 'ops', trigger: 'manual', now: NOW, ...over })
const mailTo = (to: string) => sendMail.mock.calls.map((c) => c[0]).filter((m) => m.to === to)
const previewRows = (db: Db) => (db.tables.email_blast_sends ?? []).filter((r) => String(r.blast_type).startsWith('pay_preview:'))

beforeEach(() => {
  sendMail.mockReset()
  sendMail.mockResolvedValue({})
  mockFrom = '"Green Lawn Co" <office@greenlawn.test>'
  process.env.SMTP_HOST = 'smtp.test'
})

describe('sendPayPreviews', () => {
  it('each person gets one email with only their own pay, their pay sheet, and the payroll contact as Reply-To', async () => {
    const db = build({ recipients: true })
    const week = await loadPayWeek(db.client, ORG, NOW)
    const jordan = week.people.find((p) => p.userId === 'c1')!
    const riley = week.people.find((p) => p.userId === 's1')!
    const res = await send(db)
    expect(res.ok && res.sent).toBe(2)
    const [j] = mailTo('jordan@greenlawn.test')
    expect(mailTo('jordan@greenlawn.test')).toHaveLength(1)
    expect(j.from).toBe('"Green Lawn Co" <office@greenlawn.test>')
    expect(j.replyTo).toEqual(['becky@greenlawn.test'])
    expect(j.subject).toMatch(/^Pay preview: /)
    expect(j.text).toContain('Preview, not final')
    expect(j.text).toContain('Something look wrong? Reply to this email.')
    expect(j.text).toContain(`Total: $${jordan.total.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`)
    // only their own: no other person, no job price (the $20,000 commission base), no math
    expect(j.text).not.toContain('Riley')
    expect(j.text).not.toContain(String(riley.total.toFixed(2)))
    expect(j.text).not.toMatch(/20,000|20000/)
    for (const l of jordan.lines) expect(j.text).not.toContain(l.math)
    expect(j.attachments).toHaveLength(1)
    expect(j.attachments[0].filename).toMatch(/_Preview\.pdf$/)
    expect(j.attachments[0].content.subarray(0, 4).toString()).toBe('%PDF')
    // the attached sheet is the employee copy: no street, no commission base
    const pdfText = j.attachments[0].content.toString('latin1')
    expect(pdfText).not.toContain('Elm St')
    expect(pdfText).not.toMatch(/20,000/)
    // brand: the company's own name, never ARX / ARX Capitol
    expect(`${j.subject}\n${j.text}`).toContain('Green Lawn Co')
    expect(`${j.subject}\n${j.text}`).not.toMatch(/ARX|Capitol/)
  })

  it('Reply-To falls back to the company email when no accounting people are set', async () => {
    const db = build()
    await send(db)
    expect(mailTo('jordan@greenlawn.test')[0].replyTo).toEqual(['office@greenlawn.test'])
  })

  it('a double tap / retry sends once; two taps at the same instant send once', async () => {
    const db = build()
    const periodId = await periodOf(db)
    await Promise.all([send(db, { periodId }), send(db, { periodId })])
    expect(mailTo('jordan@greenlawn.test')).toHaveLength(1)
    const again = await send(db)
    expect(again.ok && again.people.map((p) => p.status).sort()).toEqual(['already_sent', 'already_sent'])
    expect(sendMail).toHaveBeenCalledTimes(2)
    expect(previewRows(db)).toHaveLength(2)
  })

  it('a change to a person\u2019s pay lines sends an "Updated pay preview" to that person only', async () => {
    const db = build()
    await send(db)
    db.tables.comp_plans.find((p) => p.id === 'plan-closer')!.base_percentage = 8
    sendMail.mockClear()
    const res = await send(db)
    expect(res.ok && res.people.find((p) => p.userId === 'c1')!.status).toBe('updated')
    expect(res.ok && res.people.find((p) => p.userId === 's1')!.status).toBe('already_sent')
    expect(sendMail).toHaveBeenCalledTimes(1)
    expect(sendMail.mock.calls[0][0].subject).toMatch(/^Updated pay preview: /)
    expect(sendMail.mock.calls[0][0].text).toContain('Your pay preview changed')
  })

  it('no email → skipped and shown; someone who left still gets the preview of their last check', async () => {
    const db = build({ riley: { email: null } })
    const res = await send(db)
    expect(res.ok && res.people.find((p) => p.userId === 's1')!.status).toBe('no_email')
    expect(sendMail).toHaveBeenCalledTimes(1)
    const state = await loadPayPreviewState(db.client, ORG, await periodOf(db), 'ops', NOW)
    expect(state!.noEmail).toContain('s1')
    const db2 = build({ riley: { active: false } })
    const res2 = await send(db2)
    expect(res2.ok && res2.people.find((p) => p.userId === 's1')!.status).toBe('sent')
    expect(mailTo('riley@home.test')).toHaveLength(1)
  })

  it('a company with no email set up sends nothing (never another company\u2019s From)', async () => {
    mockFrom = ''
    const db = build()
    const res = await send(db)
    expect(res).toEqual(expect.objectContaining({ ok: false, code: 'no_from' }))
    expect(sendMail).not.toHaveBeenCalled()
    expect(previewRows(db)).toHaveLength(0)
  })

  it('previews only before approval: an approved week answers 409', async () => {
    const db = build()
    const week = await loadPayWeek(db.client, ORG, NOW)
    const ok = await approvePayWeek(db.client, { orgId: ORG, actorUserId: 'admin', periodId: week.period.id, expectedTotal: week.totals.amount, now: NOW })
    expect(ok.ok).toBe(true)
    const res = await sendPayPreviews(db.client, { orgId: ORG, periodId: week.period.id, actorUserId: 'ops', trigger: 'manual', now: NOW })
    expect(res).toEqual(expect.objectContaining({ ok: false, status: 409 }))
  })

  it('payroll admins and owners only', async () => {
    const db = build()
    expect(await send(db, { actorUserId: 'rep2' })).toEqual(expect.objectContaining({ ok: false, status: 403 }))
    expect(await send(db, { actorUserId: 'c1' })).toEqual(expect.objectContaining({ ok: false, status: 403 }))
    expect(sendMail).not.toHaveBeenCalled()
    expect((await send(db, { actorUserId: 'admin' })).ok).toBe(true)
  })

  it('one person only (row "Send")', async () => {
    const db = build()
    const res = await send(db, { userIds: ['s1'] })
    expect(res.ok && res.people.map((p) => p.userId)).toEqual(['s1'])
    expect(sendMail).toHaveBeenCalledTimes(1)
    expect(sendMail.mock.calls[0][0].to).toBe('riley@home.test')
  })

  it('the week approved while previews go out: the rest are skipped, not emailed', async () => {
    const db = build()
    const periodId = await periodOf(db)
    // Approved the moment the first claim is written (after the week was loaded and found open).
    const client = db.client as unknown as { from: (t: string) => unknown }
    const from = client.from.bind(client)
    client.from = (t: string) => {
      if (t === 'email_blast_sends') db.tables.payroll_periods.find((p) => p.id === periodId)!.status = 'locked'
      return from(t)
    }
    const res = await sendPayPreviews(db.client, { orgId: ORG, periodId, actorUserId: 'ops', trigger: 'manual', now: NOW })
    expect(res.ok && res.people.map((p) => p.status)).toEqual(['approved', 'approved'])
    expect(sendMail).not.toHaveBeenCalled()
  })

  it('"Add email" fills a missing email only (payroll admins), then that person can get the preview', async () => {
    const db = build({ riley: { email: null } })
    expect(await addPayEmail(db.client, { orgId: ORG, actorUserId: 'rep2', userId: 's1', email: 'r@x.test' })).toEqual(expect.objectContaining({ ok: false, status: 403 }))
    expect(await addPayEmail(db.client, { orgId: ORG, actorUserId: 'ops', userId: 's1', email: 'nope' })).toEqual(expect.objectContaining({ ok: false, status: 400 }))
    expect(await addPayEmail(db.client, { orgId: ORG, actorUserId: 'ops', userId: 's1', email: 'jordan@greenlawn.test' })).toEqual(expect.objectContaining({ ok: false, status: 409 }))
    expect(await addPayEmail(db.client, { orgId: ORG, actorUserId: 'ops', userId: 's1', email: 'riley@new.test' })).toEqual({ ok: true })
    expect(db.tables.users.find((u) => u.id === 's1')!.email).toBe('riley@new.test')
    expect(await addPayEmail(db.client, { orgId: ORG, actorUserId: 'ops', userId: 'c1', email: 'other@x.test' })).toEqual(expect.objectContaining({ ok: false, status: 409 }))
    await send(db, { userIds: ['s1'] })
    expect(mailTo('riley@new.test')).toHaveLength(1)
  })

  it('"Add email" for a no-login person also sets their auth email (no confirmation); a sign-in person keeps theirs', async () => {
    const db = build({ riley: { email: null, crm_login: false } })
    const updateUserById = jest.fn(async (..._a: unknown[]) => ({ error: null }))
    const client = Object.assign(db.client as object, { auth: { admin: { updateUserById, getUserById: async () => ({ data: { user: { app_metadata: {} } }, error: null }) } } })
    expect(await addPayEmail(client as never, { orgId: ORG, actorUserId: 'ops', userId: 's1', email: 'riley@new.test' })).toEqual({ ok: true })
    expect(updateUserById).toHaveBeenCalledWith('s1', { email: 'riley@new.test', email_confirm: true })
    const db2 = build({ riley: { email: null } })
    const update2 = jest.fn(async (..._a: unknown[]) => ({ error: null }))
    const client2 = Object.assign(db2.client as object, { auth: { admin: { updateUserById: update2, getUserById: async () => ({ data: { user: { app_metadata: {} } }, error: null }) } } })
    expect(await addPayEmail(client2 as never, { orgId: ORG, actorUserId: 'ops', userId: 's1', email: 'riley@new.test' })).toEqual({ ok: true })
    expect(update2).not.toHaveBeenCalled()
    // the auth update failing (address taken there) saves nothing
    const db3 = build({ riley: { email: null, crm_login: false } })
    const client3 = Object.assign(db3.client as object, { auth: { admin: { updateUserById: async () => ({ error: { message: 'taken' } }), getUserById: async () => ({ data: null, error: null }) } } })
    expect((await addPayEmail(client3 as never, { orgId: ORG, actorUserId: 'ops', userId: 's1', email: 'riley@new.test' })).ok).toBe(false)
    expect(db3.tables.users.find((u) => u.id === 's1')!.email).toBeNull()
  })

  it('a mail failure marks that person failed and a retry sends it', async () => {
    const db = build()
    sendMail.mockRejectedValueOnce(new Error('smtp down'))
    const res = await send(db, { userIds: ['c1'] })
    expect(res.ok && res.people[0].status).toBe('failed')
    const retry = await send(db, { userIds: ['c1'] })
    expect(retry.ok && retry.people[0].status).toBe('sent')
  })
})

describe('Pay this week status', () => {
  it('"Preview sent" for the current version, "Changed since preview" after a change', async () => {
    const db = build()
    await send(db)
    const periodId = await periodOf(db)
    let state = (await loadPayPreviewState(db.client, ORG, periodId, 'ops', NOW))!
    let week = await loadPayWeek(db.client, ORG, NOW)
    const jordan = () => week.people.find((p) => p.userId === 'c1')!
    expect(personPreviewStatus(state, 'c1', payPreviewVersion(jordan()))).toEqual({ kind: 'sent', atWords: expect.any(String) })
    db.tables.comp_plans.find((p) => p.id === 'plan-closer')!.base_percentage = 9
    week = await loadPayWeek(db.client, ORG, NOW)
    state = (await loadPayPreviewState(db.client, ORG, periodId, 'ops', NOW))!
    expect(personPreviewStatus(state, 'c1', payPreviewVersion(jordan())).kind).toBe('changed')
    expect(await loadPayPreviewState(db.client, ORG, periodId, 'rep2', NOW)).toBeNull()
  })

  it('the screen\u2019s copy of the week (JSON from the API) gives the same version as the server', async () => {
    const db = build()
    const week = await loadPayWeek(db.client, ORG, NOW)
    for (const p of week.people) expect(payPreviewVersion(JSON.parse(JSON.stringify(p)))).toBe(payPreviewVersion(p))
  })
})

describe('automatic weekly previews (owner setting)', () => {
  it('only an owner saves it; the generic settings save cannot; browsers never get it', async () => {
    const db = build()
    expect((await savePayPreviewSchedule(db.client, { orgId: ORG, actorUserId: 'ops', auto: true, weekday: 4, hour: 15 })).ok).toBe(false)
    const ok = await savePayPreviewSchedule(db.client, { orgId: ORG, actorUserId: 'admin', auto: true, weekday: 4, hour: 15 })
    expect(ok).toEqual({ ok: true, schedule: { auto: true, weekday: 4, hour: 15, savedBy: 'admin' } })
    expect((await mergeOrgSettings(db.client, ORG, { payPreview: { auto: false } })).error).toBeTruthy()
    expect(settingsForBrowser(db.tables.orgs[0].settings)).not.toHaveProperty('payPreview')
  })

  it('never creates a week: no week yet → nothing', async () => {
    const db = build({ settings: { payPreview: { auto: true, weekday: 4, hour: 15, savedBy: 'admin' } } })
    expect((await runAutoPayPreviews(db.client, { id: ORG, settings: db.tables.orgs[0].settings, timezone: 'America/New_York' }, NOW)).status).toBe('no_week')
    expect(db.tables.payroll_periods).toHaveLength(0)
  })

  it('an already approved week is recorded as skipped in the ledger', async () => {
    const db = build({ settings: { payPreview: { auto: true, weekday: 4, hour: 15, savedBy: 'admin' } } })
    const week = await loadPayWeek(db.client, ORG, NOW)
    await approvePayWeek(db.client, { orgId: ORG, actorUserId: 'admin', periodId: week.period.id, expectedTotal: week.totals.amount, now: NOW })
    sendMail.mockClear()
    expect((await runAutoPayPreviews(db.client, { id: ORG, settings: db.tables.orgs[0].settings, timezone: 'America/New_York' }, NOW)).status).toBe('skipped_approved')
    expect(db.tables.email_blast_sends.some((r) => String(r.blast_type).includes(':auto:skipped_approved:'))).toBe(true)
    expect(sendMail).not.toHaveBeenCalled()
  })

  it('runs once on the chosen local day and hour, under the owner who turned it on', async () => {
    const db = build({ settings: { payPreview: { auto: true, weekday: 4, hour: 15, savedBy: 'admin' } } })
    await loadPayWeek(db.client, ORG, NOW) // the week exists (Pay this week made it)
    const org = { id: ORG, settings: db.tables.orgs[0].settings, timezone: 'America/New_York' }
    // 2026-10-22 is a Thursday; 20:00Z = 4 PM in New York.
    expect((await runAutoPayPreviews(db.client, org, new Date('2026-10-22T18:00:00Z'))).status).toBe('not_due')
    expect(await runAutoPayPreviews(db.client, org, NOW)).toEqual({ status: 'ran', sent: 2, failed: 0 })
    expect((await runAutoPayPreviews(db.client, org, new Date('2026-10-22T21:00:00Z'))).status).toBe('already_ran')
    expect(sendMail).toHaveBeenCalledTimes(2)
  })

  it('stops if the owner who turned it on is no longer an owner; off by default', async () => {
    const db = build({ settings: { payPreview: { auto: true, weekday: 4, hour: 15, savedBy: 'ops' } } })
    await loadPayWeek(db.client, ORG, NOW)
    expect((await runAutoPayPreviews(db.client, { id: ORG, settings: db.tables.orgs[0].settings, timezone: 'America/New_York' }, NOW)).status).toBe('owner_gone')
    expect(readPayPreviewSchedule({}).auto).toBe(false)
    expect(autoPreviewDue(readPayPreviewSchedule({}), { weekday: 1, hour: 9 })).toBe(false)
  })
})

describe('pure parts', () => {
  it('employee copy of the pay sheet: same lines and total, no customer, street, office reason or commission math', () => {
    const week = { state: 'draft' as const, period: { payDate: '2026-10-30', weekStart: '2026-10-19', weekEnding: '2026-10-25' } as never }
    const person = {
      userId: 'u', name: 'Jo', roleLabel: '', total: 1450, raw: 1450, hoursMissing: false,
      lines: [
        { kind: 'Commission' as const, what: '26-0141 · 12 Elm St', math: '7% of $20,000.00', amount: 1400, jobId: 'j1', jobNumber: '26-0141', customer: 'Pat Smith', address: '12 Elm St' },
        { kind: 'Adjustment' as const, what: 'Fix', math: 'Office: he was late twice', amount: 50, adjustmentId: 'a1', adjustmentKind: 'fix' },
      ],
    }
    const full = buildPaySheet(week, person, { labels: {}, showMath: true })
    const emp = buildPaySheet(week, person, { labels: {}, showMath: true }, { employeeCopy: true })
    expect(JSON.stringify(full)).toMatch(/Pat Smith|Elm St/)
    const text = JSON.stringify(emp)
    for (const bad of ['Pat Smith', 'Elm St', '20,000', 'late twice']) expect(text).not.toContain(bad)
    expect(emp.total).toBe(full.total)
    expect(emp.rows.map((r) => r.amount)).toEqual(full.rows.map((r) => r.amount))
    expect(emp.rows[0].job).toBe('Job 26-0141')
    expect(emp.employeeCopy).toBe(true)
  })

  it('line words are fixed per kind: never math, never an adjustment reason or bonus text', () => {
    expect(previewLineLabel({ kind: 'Commission', what: '26-0141 · 12 Elm St', jobNumber: '26-0141' })).toBe('Commission · Job 26-0141')
    expect(previewLineLabel({ kind: 'Bonus', what: 'internal note about Sam' })).toBe('Bonus')
    expect(previewLineLabel({ kind: 'Adjustment', what: 'Fix', adjustmentKind: 'fix' })).toBe('Fix')
  })

  it('hours by day: job time, paid drive and lunch per local day (company zone)', () => {
    const tz = 'America/New_York'
    const at = (s: string) => Date.parse(s)
    const t = {
      paid: [{ start: at('2026-10-19T12:00:00Z'), end: at('2026-10-19T21:00:00Z') }],
      travel: [{ start: at('2026-10-19T15:00:00Z'), end: at('2026-10-19T15:30:00Z') }],
      breaks: [{ start: at('2026-10-19T16:00:00Z'), end: at('2026-10-19T16:30:00Z') }],
    }
    const days = paidTimeByDay(t, at('2026-10-19T04:00:00Z'), at('2026-10-26T03:59:59Z'), tz)
    expect(days).toEqual([{ day: '2026-10-19', paidSeconds: 9 * 3600, jobSeconds: 8.5 * 3600, driveSeconds: 1800, breakSeconds: 1800 }])
    const body = payPreviewBody({ person: { name: 'Jo Crew', total: 100, raw: 100, hours: { regular: 9, overtime: 0 }, lines: [{ kind: 'Hourly', what: 'Hourly', math: '9 hrs × $20.00', amount: 100 }] }, weekStart: '2026-10-19', weekEnding: '2026-10-25', payDate: '2026-10-30', days, updated: false, sheetAttached: true, companyName: 'Green Lawn Co', canReply: true })
    expect(body).toContain('Mon, Oct 19: 9.00 h paid (job 8.50 h, paid drive 0.50 h, lunch 0.50 h (not paid))')
    expect(body).toContain('Regular: 9.00 h · Overtime: 0.00 h')
    expect(body).toContain('Hi Jo,')
  })
})
