/**
 * The switch for the new sales page and the new /trial (lib/front-page.ts): off by default, and on only at the product's own
 * address. Also: what search engines are told, and that the walkthrough email says what the visitor does.
 * @jest-environment node
 */
import { frontPageSearch, showsNewFrontPage } from '@/lib/front-page'

const BASE = 'product.test'
const h = (values: Record<string, string>) => ({ get: (name: string) => values[name.toLowerCase()] ?? null })
const env = { ...process.env }
beforeEach(() => {
  process.env.APP_BASE_DOMAIN = BASE
  process.env.NEW_FRONT_PAGE = 'true'
})
afterAll(() => {
  process.env = env
})

const ON = [BASE, `www.${BASE}`, `WWW.PRODUCT.TEST`, `${BASE}.`, `${BASE}:443`]
const OFF = [`acme.${BASE}`, `arxhome.${BASE}`, `www.acme.${BASE}`, 'old-app.vercel.app', 'localhost:3000', `evil-${BASE}`, `${BASE}.evil.test`, 'unknown.test', '']

it('is off unless the server says so, even at the right address', () => {
  for (const value of [undefined, '', 'false', '1', 'TRUE']) {
    if (value === undefined) delete process.env.NEW_FRONT_PAGE
    else process.env.NEW_FRONT_PAGE = value
    for (const host of ON) expect(showsNewFrontPage(h({ host }))).toBe(false)
    expect(frontPageSearch(h({ host: BASE }), '/')).toEqual({})
    expect(frontPageSearch(h({ host: 'old-app.vercel.app' }), '/')).toEqual({})
  }
})

it('shows only on the bare product domain and www.', () => {
  for (const host of ON) expect([host, showsNewFrontPage(h({ host }))]).toEqual([host, true])
  for (const host of OFF) expect([host, showsNewFrontPage(h({ host }))]).toEqual([host, false])
  expect(showsNewFrontPage(h({}))).toBe(false)
})

it('never reads a forwarded host', () => {
  for (const name of ['x-forwarded-host', 'x-original-host', 'forwarded']) {
    expect(showsNewFrontPage(h({ host: 'old-app.vercel.app', [name]: BASE }))).toBe(false)
    expect(showsNewFrontPage(h({ host: `acme.${BASE}`, [name]: `www.${BASE}` }))).toBe(false)
    expect(showsNewFrontPage(h({ [name]: BASE }))).toBe(false)
  }
})

it('stays off while the product domain is not configured', () => {
  delete process.env.APP_BASE_DOMAIN
  expect(showsNewFrontPage(h({ host: BASE }))).toBe(false)
  expect(frontPageSearch(h({ host: BASE }), '/')).toEqual({})
})

it('names the product address as the real one, and keeps every other address out of search once on', () => {
  expect(frontPageSearch(h({ host: `www.${BASE}` }), '/')).toMatchObject({ alternates: { canonical: `https://${BASE}` }, robots: { index: true } })
  expect(frontPageSearch(h({ host: BASE }), '/trial')).toMatchObject({ alternates: { canonical: `https://${BASE}/trial` } })
  expect(frontPageSearch(h({ host: 'old-app.vercel.app' }), '/')).toEqual({ robots: { index: false, follow: false } })
})

it('gives the share picture as a whole address on the product domain', async () => {
  jest.doMock('next/headers', () => ({ headers: () => h({ host: `www.${BASE}` }) }))
  for (const part of ['@/components/landing/front/FrontPage', '@/components/landing/RoofStory', '@/components/landing/Reveal']) jest.doMock(part, () => () => null)
  const { generateMetadata } = await import('@/app/page')
  const meta = generateMetadata()
  const card = `https://${BASE}/brand/share-card.png`
  expect(meta.openGraph?.images).toEqual([expect.objectContaining({ url: card })])
  expect(meta.twitter?.images).toEqual([card])
})

describe('the walkthrough email', () => {
  const sent: { html: string }[] = []
  beforeAll(() => {
    jest.doMock('@/lib/setter-email', () => ({ getMailTransport: () => ({ sendMail: async (m: { html: string }) => void sent.push(m) }) }))
    jest.doMock('@/lib/crm-email-from', () => ({ getCrmEmailFrom: async () => 'crm@product.test' }))
    jest.doMock('@/lib/db-rate-limit', () => ({ takeSharedAttempt: async () => ({ ok: true }) }))
    jest.doMock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))
  })
  const post = async (extra: Record<string, unknown>) => {
    const { POST } = await import('@/app/api/trial-signup/route')
    const body = { firstName: 'A', lastName: 'B', email: 'a@b.co', phone: '1', companyName: 'C', teamSize: '1-5 people', ...extra }
    return POST(new Request('https://product.test/api/trial-signup', { method: 'POST', body: JSON.stringify(body) }) as never)
  }

  it('says the trade, and only one the form offers', async () => {
    expect((await post({ trade: 'Exterior cleaning' })).status).toBe(200)
    expect(sent[0].html).toContain('What they do:')
    expect(sent[0].html).toContain('Exterior cleaning')
    await post({ trade: '<b>anything</b>' })
    expect(sent[1].html).not.toContain('What they do:')
    expect(sent[1].html).not.toContain('anything')
    await post({})
    expect(sent[2].html).not.toContain('What they do:')
  })
})
