/** @jest-environment node */
/** The website's walkthrough form: with HQ off it does exactly what it did (one email); with HQ on it also keeps a copy, and a copy that fails never costs the email. */
import { NextRequest } from 'next/server'

const sent: Array<Record<string, unknown>> = []
const kept: unknown[] = []
let insertAnswer: () => Promise<{ error: unknown }>
jest.mock('@/lib/setter-email', () => ({ getMailTransport: () => ({ sendMail: async (m: Record<string, unknown>) => void sent.push(m) }) }))
jest.mock('@/lib/crm-email-from', () => ({ getCrmEmailFrom: async () => 'x@product.test' }))
jest.mock('@/lib/db-rate-limit', () => ({ takeSharedAttempt: async () => ({ ok: true }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({ from: (t: string) => {
  const open = { eq: () => open, is: () => open, limit: async () => ({ data: [], error: null }) }
  return { select: () => open, insert: (row: unknown) => { kept.push([t, row]); return insertAnswer() } }
} }) }))

import { POST } from '@/app/api/trial-signup/route'

const env = process.env
beforeEach(() => {
  process.env = { ...env, APP_BASE_DOMAIN: 'crm-product.test', DEPLOYMENT_ORG_ID: '', HQ_PEOPLE: '' }
  sent.length = kept.length = 0
  insertAnswer = async () => ({ error: null })
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => { process.env = env; jest.restoreAllMocks() })
const ask = async (more: object = {}) => {
  const res = await POST(new NextRequest('https://crm-product.test/api/trial-signup', { method: 'POST', body: JSON.stringify({ firstName: 'Sam', lastName: 'Lee', email: 'sam@lee.test', phone: '555-0100', companyName: 'Lee Lawn', teamSize: '1-5 people', currentCrm: 'Paper', ...more }) }))
  return [res.status, await res.json()]
}

it('HQ off: the email, and nothing is stored', async () => {
  expect(await ask()).toEqual([200, { success: true }])
  expect([sent.length, kept]).toEqual([1, []])
})
it('HQ on: the same email, and one row on New people', async () => {
  process.env.HQ_PEOPLE = '11111111-1111-4111-8111-111111111111'
  expect(await ask()).toEqual([200, { success: true }])
  expect(sent).toHaveLength(1)
  expect(kept).toEqual([['hq_people_requests', { id: expect.stringMatching(/^[0-9a-f-]{36}$/), source: 'website', name: 'Sam Lee', company: 'Lee Lawn', email: 'sam@lee.test', phone: '555-0100', details: 'Team: 1-5 people\nUses now: Paper' }]])
  await ask({ trial_hp_ref_7q: 'bot' })
  expect(kept).toHaveLength(1)
})
it.each([['the table is missing', async () => ({ error: { code: 'PGRST205' } })], ['the database is down', async () => { throw new Error('down') }], ['the database never answers', () => new Promise(() => undefined)]])('HQ on and %s: the visitor still gets a yes', async (_n, answer) => {
  process.env.HQ_PEOPLE = '11111111-1111-4111-8111-111111111111'
  insertAnswer = answer as typeof insertAnswer
  expect(await ask()).toEqual([200, { success: true }])
  expect(sent).toHaveLength(1)
})
