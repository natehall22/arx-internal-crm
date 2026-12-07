/** @jest-environment node */
import { createHmac } from 'node:crypto'

const suppressed: Array<{ orgId: string; channel: string; address: string; reason: string }> = []
const seen = new Set<string>()
jest.mock('@/lib/customer-message-suppressions', () => ({
  // Same contract as the real writer: first row per company + channel + address wins (idempotent).
  suppressAddress: async (_a: unknown, orgId: string, channel: string, address: string, reason: string) => {
    const key = `${orgId}|${channel}|${address.toLowerCase()}`
    if (seen.has(key)) return
    seen.add(key)
    suppressed.push({ orgId, channel, address: address.toLowerCase(), reason })
  },
}))

import { parseResendEvent, processResendEvent, suppressionReasonFor, verifySvixSignature } from '@/lib/resend-webhook'

type Row = Record<string, any>
const pick = (r: Row, col: string) => (col.includes('->') ? col.split(/->>?/).reduce((v: any, k) => (v == null ? undefined : v[k]), r) : r[col])
function fakeAdmin(tables: Record<string, Row[]>, opts: { fail?: boolean } = {}) {
  return {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = []
      const q: any = {
        select: () => q,
        eq: (c: string, v: unknown) => (filters.push((r) => pick(r, c) === v), q),
        gte: (c: string, v: string) => (filters.push((r) => String(r[c]) >= v), q),
        limit: () => q,
        order: () => q,
        range: () => q,
        then: (res: any, rej: any) => Promise.resolve(opts.fail ? { data: null, error: { message: 'down' } } : { data: (tables[table] ?? []).filter((r) => filters.every((f) => f(r))), error: null }).then(res, rej),
      }
      return q
    },
  } as any
}

const now = new Date().toISOString()
const tables = {
  orgs: [
    { id: 'orig', name: 'Original Roofing & Exteriors', settings: { mail: { via: 'resend', from_domain: 'original.test' } } },
    { id: 'p', name: 'Precision', settings: {} },
    { id: 'twin1', name: 'Twin Co', settings: {} },
    { id: 'twin2', name: 'Twin Co', settings: {} },
    { id: 'odd', name: 'Smith "Lawn"  <Care>', settings: {} },
  ],
  customer_messages: [{ id: 'm1', org_id: 'twin2', channel: 'email', to_address: 'gone@x.test', created_at: now }],
}
const env = process.env.COMPANY_MAIL_FROM_DOMAIN
beforeEach(() => {
  suppressed.length = 0
  seen.clear()
  process.env.COMPANY_MAIL_FROM_DOMAIN = 'mail.product.test'
})
afterAll(() => {
  if (env === undefined) delete process.env.COMPANY_MAIL_FROM_DOMAIN; else process.env.COMPANY_MAIL_FROM_DOMAIN = env
})

const ev = (o: Partial<{ type: string; from: string; to: string[]; bounceType: string | null }>) => ({ type: 'email.bounced', from: '', to: ['gone@x.test'], bounceType: 'Permanent', emailId: 'e1', ...o })

describe('signature (Svix)', () => {
  const key = Buffer.from('super-secret-key-bytes')
  const secret = `whsec_${key.toString('base64')}`
  const sign = (id: string, ts: string, body: string) => createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64')
  const hdr = (h: Record<string, string>) => new Headers(h)
  const nowMs = 1_765_000_000_000
  const ts = String(nowMs / 1000)
  const body = '{"type":"email.bounced"}'

  it('accepts a valid v1 signature (among several)', () => {
    expect(verifySvixSignature(secret, body, hdr({ 'svix-id': 'msg_1', 'svix-timestamp': ts, 'svix-signature': `v1,AAAA v1,${sign('msg_1', ts, body)}` }), nowMs)).toBe(true)
  })
  it('refuses a changed body, a wrong secret, missing headers, and an old timestamp', () => {
    const sig = `v1,${sign('msg_1', ts, body)}`
    expect(verifySvixSignature(secret, body + ' ', hdr({ 'svix-id': 'msg_1', 'svix-timestamp': ts, 'svix-signature': sig }), nowMs)).toBe(false)
    expect(verifySvixSignature(`whsec_${Buffer.from('other').toString('base64')}`, body, hdr({ 'svix-id': 'msg_1', 'svix-timestamp': ts, 'svix-signature': sig }), nowMs)).toBe(false)
    expect(verifySvixSignature(secret, body, hdr({ 'svix-timestamp': ts, 'svix-signature': sig }), nowMs)).toBe(false)
    expect(verifySvixSignature(secret, body, hdr({ 'svix-id': 'msg_1', 'svix-timestamp': ts, 'svix-signature': sig }), nowMs + 6 * 60_000)).toBe(false)
    expect(verifySvixSignature(secret, body, hdr({ 'svix-id': 'msg_1', 'svix-timestamp': ts, 'svix-signature': sig.replace('v1', 'v2') }), nowMs)).toBe(false)
  })
})

describe('events', () => {
  it('parses Resend payloads; only permanent bounces and complaints suppress', () => {
    const e = parseResendEvent(JSON.stringify({ type: 'email.bounced', data: { email_id: 'e', from: 'A <a@o.test>', to: ['x@y.test'], bounce: { type: 'Permanent' } } }))!
    expect(e).toMatchObject({ type: 'email.bounced', from: 'A <a@o.test>', to: ['x@y.test'], bounceType: 'Permanent' })
    expect(suppressionReasonFor(e)).toBe('bounced')
    expect(suppressionReasonFor({ ...e, bounceType: 'Temporary' })).toBeNull()
    expect(suppressionReasonFor({ ...e, type: 'email.complained' })).toBe('complained')
    expect(suppressionReasonFor({ ...e, type: 'email.delivered' })).toBeNull()
    expect(parseResendEvent('not json')).toBeNull()
  })

  it('own domain → that company; a replay is a no-op', async () => {
    const admin = fakeAdmin(tables)
    const e = ev({ from: '"Original Roofing & Exteriors" <info@original.test>', to: ['Gone@X.test'] })
    expect(await processResendEvent(admin, e)).toEqual({ status: 200, handled: 'bounced' })
    expect(await processResendEvent(admin, e)).toEqual({ status: 200, handled: 'bounced' })
    expect(suppressed).toEqual([{ orgId: 'orig', channel: 'email', address: 'gone@x.test', reason: 'bounced' }])
  })

  it('shared domain → the company whose no-reply From matches exactly', async () => {
    await processResendEvent(fakeAdmin(tables), ev({ type: 'email.complained', from: '"Precision" <no-reply@mail.product.test>' }))
    expect(suppressed).toEqual([{ orgId: 'p', channel: 'email', address: 'gone@x.test', reason: 'complained' }])
  })

  it('shared domain: a name the From cleaner changes still matches (compared as built, not by the stored name)', async () => {
    await processResendEvent(fakeAdmin(tables), ev({ from: '"Smith Lawn Care" <no-reply@mail.product.test>' }))
    expect(suppressed.map((s) => s.orgId)).toEqual(['odd'])
  })

  it('two companies with one name: narrowed to the one that emailed the address, else nothing', async () => {
    await processResendEvent(fakeAdmin(tables), ev({ from: '"Twin Co" <no-reply@mail.product.test>' }))
    expect(suppressed.map((s) => s.orgId)).toEqual(['twin2'])
    suppressed.length = 0
    const r = await processResendEvent(fakeAdmin(tables), ev({ from: '"Twin Co" <no-reply@mail.product.test>', to: ['other@x.test'] }))
    expect(r.handled).toBe('unknown_company')
    expect(suppressed).toEqual([])
  })

  it('never guesses: unknown domain, other shared mailbox, several recipients, temporary bounce', async () => {
    const admin = fakeAdmin(tables)
    expect((await processResendEvent(admin, ev({ from: 'X <a@nobody.test>' }))).handled).toBe('unknown_company')
    expect((await processResendEvent(admin, ev({ from: '"Precision" <billing@mail.product.test>' }))).handled).toBe('unknown_company')
    expect((await processResendEvent(admin, ev({ from: 'X <info@original.test>', to: ['a@x.test', 'b@x.test'] }))).handled).toBe('ambiguous_recipient')
    expect((await processResendEvent(admin, ev({ from: 'X <info@original.test>', bounceType: 'Temporary' }))).handled).toBe('ignored')
    expect(suppressed).toEqual([])
  })

  it('a database error answers 500 so Resend retries', async () => {
    expect(await processResendEvent(fakeAdmin(tables, { fail: true }), ev({ from: 'X <info@original.test>' }))).toEqual({ status: 500, handled: 'error' })
  })
})
