/** @jest-environment node */
// The original company on the shared Resend path (orgs.settings.mail): off by default, its own From byte for byte, one step back.
const sendMailSmtp = jest.fn(async () => ({ messageId: 'smtp-1', accepted: ['c@x.test'], rejected: [] }))
jest.mock('nodemailer', () => ({ __esModule: true, default: { createTransport: () => ({ sendMail: sendMailSmtp }) } }))
jest.mock('@/lib/support/send-guard', () => ({ assertNoSupportSend: async () => undefined }))
jest.mock('@/lib/demo-org', () => ({ ...jest.requireActual('@/lib/demo-org'), isDemoSenderOrg: async () => false }))

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { buildResendPayload, ownDomainFrom, readCompanyMailSetting, resendTuning, resetCompanyMailWarning } from '@/lib/company-mail'

const orig: Record<string, any> = { id: 'orig', name: 'Original Roofing & Exteriors', email: 'info@original.test', original_brand: true, settings: { brand: { website: 'x' } } }
const fake = createFakeDb({ orgs: [orig, { id: 'other', name: 'Other Co', email: 'office@other.test', original_brand: false, settings: {} }] })
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => fake.client }))

import { getMailTransport } from '@/lib/setter-email'

const fetchMock = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ id: 'rs_1' }) }))
const env = { k: process.env.RESEND_API_KEY, d: process.env.COMPANY_MAIL_FROM_DOMAIN }
const setMail = (mail: unknown) => {
  const row = (fake as any).tables?.orgs?.find((r: any) => r.id === 'orig') ?? orig
  row.settings = mail === undefined ? { brand: { website: 'x' } } : { brand: { website: 'x' }, mail }
}
beforeEach(() => {
  sendMailSmtp.mockClear()
  fetchMock.mockClear()
  resetCompanyMailWarning()
  resendTuning.gapMs = 0
  resendTuning.sleep = async () => undefined
  ;(global as any).fetch = fetchMock
  process.env.RESEND_API_KEY = 're_test'
  process.env.COMPANY_MAIL_FROM_DOMAIN = 'mail.product.test'
  setMail(undefined)
})
afterAll(() => {
  if (env.k === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = env.k
  if (env.d === undefined) delete process.env.COMPANY_MAIL_FROM_DOMAIN; else process.env.COMPANY_MAIL_FROM_DOMAIN = env.d
})

const sentBody = () => JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body)
// The two From strings the original company's callers write today (getCrmEmailFrom legacy, formatFromHeader(orgs.name, email)).
const LEGACY = 'Original Roofing <info@original.test>'
const IDENTITY = '"Original Roofing & Exteriors" <info@original.test>'

it('unset: the original company stays on SMTP, exactly the message given', async () => {
  const m = { from: LEGACY, to: 'c@x.test', subject: 'Hi', html: '<p>hi</p>' }
  await getMailTransport('orig').sendMail(m)
  expect(sendMailSmtp).toHaveBeenCalledWith(m)
  expect(fetchMock).not.toHaveBeenCalled()
})

it('a from_domain alone (no via) does not move the original company', async () => {
  setMail({ from_domain: 'original.test' })
  await getMailTransport('orig').sendMail({ from: LEGACY, to: 'c@x.test', subject: 'Hi' })
  expect(sendMailSmtp).toHaveBeenCalledTimes(1)
  expect(fetchMock).not.toHaveBeenCalled()
})

it.each([LEGACY, IDENTITY])('via resend + own domain: From %s goes out byte-identical, no Reply-To added', async (from) => {
  setMail({ via: 'resend', from_domain: 'original.test' })
  await getMailTransport('orig').sendMail({ from, to: 'c@x.test', subject: 'Hi', html: '<p>hi</p>', text: 'hi', headers: { 'List-Unsubscribe': '<https://u.test>' } })
  expect(sendMailSmtp).not.toHaveBeenCalled()
  const body = sentBody()
  expect(body.from).toBe(from)
  expect(body.reply_to).toBeUndefined()
  expect(body.subject).toBe('Hi')
  expect(body.html).toBe('<p>hi</p>')
  expect(body.text).toBe('hi')
  expect(body.headers).toEqual({ 'List-Unsubscribe': '<https://u.test>' })
})

it('via resend: the caller Reply-To is kept as given', async () => {
  setMail({ via: 'resend', from_domain: 'original.test' })
  await getMailTransport('orig').sendMail({ from: IDENTITY, to: 'c@x.test', replyTo: 'rep@original.test', subject: 'Hi' })
  expect(sentBody().reply_to).toBe('rep@original.test')
})

it('via resend: a From off the own domain (or a subdomain) falls back to no-reply with the company Reply-To', async () => {
  setMail({ via: 'resend', from_domain: 'original.test' })
  for (const from of ['Someone <x@elsewhere.test>', 'Sub <info@mail.original.test>', 'Look-alike <info@original.test.evil.test>']) {
    fetchMock.mockClear()
    await getMailTransport('orig').sendMail({ from, to: 'c@x.test', subject: 'Hi' })
    const body = sentBody()
    expect(body.from).toBe('"Original Roofing & Exteriors" <no-reply@mail.product.test>')
    expect(body.reply_to).toBe('info@original.test')
  }
})

it('flipping back (setting removed) returns the original company to SMTP', async () => {
  setMail({ via: 'resend', from_domain: 'original.test' })
  await getMailTransport('orig').sendMail({ from: LEGACY, to: 'c@x.test', subject: 'Hi' })
  expect(fetchMock).toHaveBeenCalledTimes(1)
  setMail(undefined)
  await getMailTransport('orig').sendMail({ from: LEGACY, to: 'c@x.test', subject: 'Hi' })
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(sendMailSmtp).toHaveBeenCalledTimes(1)
  setMail({ via: 'smtp', from_domain: 'original.test' })
  await getMailTransport('orig').sendMail({ from: LEGACY, to: 'c@x.test', subject: 'Hi' })
  expect(sendMailSmtp).toHaveBeenCalledTimes(2)
})

it('another company without a setting is unchanged (no-reply From)', async () => {
  await getMailTransport('other').sendMail({ from: 'Other Co <office@other.test>', to: 'c@x.test', subject: 'Hi' })
  expect(sentBody().from).toBe('"Other Co" <no-reply@mail.product.test>')
})

describe('readCompanyMailSetting / ownDomainFrom', () => {
  it('reads only plain domains and never the shared domain', () => {
    expect(readCompanyMailSetting({ mail: { via: 'resend', from_domain: ' Original.TEST ' } }, 'mail.product.test')).toEqual({ viaResend: true, ownDomain: 'original.test' })
    expect(readCompanyMailSetting({ mail: { from_domain: 'mail.product.test' } }, 'mail.product.test').ownDomain).toBeNull()
    expect(readCompanyMailSetting({ mail: { from_domain: 'bad domain' } }, 'x.test').ownDomain).toBeNull()
    expect(readCompanyMailSetting({ mail: ['resend'] }, 'x.test')).toEqual({ viaResend: false, ownDomain: null })
    expect(readCompanyMailSetting(null, 'x.test')).toEqual({ viaResend: false, ownDomain: null })
  })
  it('refuses header injection and several mailboxes', () => {
    expect(ownDomainFrom('A <a@o.test>\r\nBcc: x@evil.test', 'o.test')).toBeNull()
    expect(ownDomainFrom('a@o.test, b@o.test', 'o.test')).toBeNull()
    expect(ownDomainFrom({ name: 'A', address: 'a@o.test' }, 'o.test')).toBe('"A" <a@o.test>')
    expect(ownDomainFrom('A <a@o.test>', null)).toBeNull()
  })
  it('payload keeps own From even with no company email', () => {
    const p = buildResendPayload({ apiKey: 'k', domain: 'd.test', companyName: 'X', companyEmail: null, ownDomain: 'o.test' }, { from: 'X <a@o.test>', to: 'c@x.test', subject: 's' })
    expect(p.from).toBe('X <a@o.test>')
  })
})

describe('migration 202612070030 (switch + undo)', () => {
  // Behavior checked against a real Postgres 16 when written (apply / refuse / undo per org / guard); these lock the text.
  const sql = readFileSync(join(process.cwd(), 'supabase/migrations/202612070030_company_mail_setting.sql'), 'utf8')
  it('undo is keyed to ONE company: org required, newest run of that org only', () => {
    expect(sql).toMatch(/FUNCTION release_backups\.undo_company_mail_setting\(p_org uuid, p_run uuid DEFAULT NULL\)/)
    expect(sql).toMatch(/IF p_org IS NULL THEN RAISE EXCEPTION/)
    expect(sql).toMatch(/WHERE r\.org_id = p_org AND r\.undone_at IS NULL[\s\S]{0,120}ORDER BY r\.applied_at DESC\s+LIMIT 1/)
    expect(sql).toMatch(/\(o\.settings -> 'mail'\) IS NOT DISTINCT FROM t\.applied_mail/)
    expect(sql).not.toMatch(/undo_company_mail_setting\(p_run uuid/)
  })
  it('apply refuses the original company with no domain, and a domain another company holds', () => {
    expect(sql).toMatch(/p_via = 'resend' AND v_domain IS NULL AND EXISTS \(SELECT 1 FROM public\.orgs o WHERE o\.id = p_org AND o\.original_brand\)/)
    expect(sql).toMatch(/o\.id <> p_org AND lower\(o\.settings -> 'mail' ->> 'from_domain'\) = v_domain/)
  })
  it('guard trigger refuses non-server roles changing settings.mail', () => {
    expect(sql).toMatch(/IF v_role IN \('service_role', ''\) THEN RETURN NEW; END IF;/)
    expect(sql).toMatch(/\(NEW\.settings -> 'mail'\) IS DISTINCT FROM \(OLD\.settings -> 'mail'\)/)
    expect(sql).not.toMatch(/\bdrop\b\s+(table|column|policy|constraint)/i)
  })
})
