/** @jest-environment node */
/** The email logo: a real PNG or JPG with its size worked out, or the name. It never holds up a send and never throws. */
import sharp from 'sharp'

import { emailLogoSize, EMAIL_LOGO_WAIT_MS, emailBox, forgetEmailLogos, loadEmailLogo } from '@/lib/email-logo'

const APP = 'https://acme.crm.test'
const org = (name = 'logo.png') => ({ id: 'org-a', logo_url: `org/org-a/${name}?v=1` })
const png = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#b08d3c' } }).png().toBuffer()
const row = { value: org() as { logo_url?: string } }
const orgs = { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row.value, error: null }) }) }) }
const admin = { from: () => orgs, storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: 'https://files.test/x' }, error: null }) }) } } as never
const fetchMock = jest.fn()
const serve = (bytes: Buffer, type: string) => fetchMock.mockImplementation(async () => new Response(new Uint8Array(bytes), { headers: { 'content-type': type } }))

beforeEach(() => { forgetEmailLogos(); fetchMock.mockReset(); global.fetch = fetchMock as never })
afterEach(() => jest.useRealTimers())

it('fits 240 x 60 in true proportions and never enlarges', () => {
  expect(emailBox({ width: 2000, height: 500 })).toEqual({ width: 240, height: 60 })
  expect(emailBox({ width: 3000, height: 300 })).toEqual({ width: 240, height: 24 })
  expect(emailBox({ width: 900, height: 900 })).toEqual({ width: 60, height: 60 })
  expect(emailBox({ width: 100, height: 30 })).toEqual({ width: 100, height: 30 })
  expect(emailBox({ width: 0, height: 30 })).toBeNull()
  expect(emailBox({ width: 50000, height: 1 })).toBeNull()
})

it('goes by what the file is, not its name or its label', async () => {
  const p = await png(800, 200)
  expect(await emailLogoSize(p, 'image/png')).toEqual({ width: 240, height: 60 })
  expect(await emailLogoSize(await sharp(p).jpeg().toBuffer(), 'image/jpeg')).toEqual({ width: 240, height: 60 })
  for (const [bytes, type] of [
    [await sharp(p).webp().toBuffer(), 'image/png'],
    [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'), 'image/png'],
    [p, 'image/svg+xml'], // a PNG the mail app would be told is an SVG
    [await sharp(p).withMetadata({ orientation: 6 }).jpeg().toBuffer(), 'image/jpeg'],
  ] as Array<[Buffer, string]>) expect(await emailLogoSize(bytes, type)).toBeNull()
})

it('gives the link and box, reads the file once, and has no logo for a company or an address without one', async () => {
  serve(await png(2000, 500), 'image/png')
  const logo = await loadEmailLogo(admin, org(), APP)
  expect(logo).toMatchObject({ width: 240, height: 60, url: expect.stringMatching(/^https:\/\/acme\.crm\.test\/api\/org-logo\/org-a\?v=/) })
  expect(await loadEmailLogo(admin, org(), APP)).toEqual(logo)
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(await loadEmailLogo(admin, { id: 'org-a' }, APP)).toBeNull()
  expect(await loadEmailLogo(admin, org(), null)).toBeNull()
})

it('measures the same version the link shows, refuses a redirect, and does not download a huge file', async () => {
  serve(await png(100, 50), 'image/png')
  const logo = (await loadEmailLogo(admin, org(), APP))!
  const v = new URL(logo.url).searchParams.get('v')
  expect(fetchMock.mock.calls[0]).toEqual([`https://files.test/x?v=${v}`, expect.objectContaining({ redirect: 'error' })])
  forgetEmailLogos()
  const read = jest.fn()
  fetchMock.mockResolvedValue({ ok: true, headers: new Headers({ 'content-type': 'image/png', 'content-length': String(3 * 1024 * 1024) }), arrayBuffer: read, body: { cancel: async () => undefined } })
  expect(await loadEmailLogo(admin, org(), APP)).toBeNull()
  expect(read).not.toHaveBeenCalled()
})

it('missing, broken or cut short: no logo, no throw', async () => {
  fetchMock.mockRejectedValueOnce(new Error('down'))
  expect(await loadEmailLogo(admin, org(), APP)).toBeNull()
  forgetEmailLogos()
  serve(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]), 'image/png')
  expect(await loadEmailLogo(admin, org(), APP)).toBeNull()
  expect(await loadEmailLogo({ from: () => orgs, storage: { from: () => { throw new Error('no storage') } } } as never, org('logo.jpg'), APP)).toBeNull()
})

it('a logo that never answers is given up on, and the next email does not wait again', async () => {
  jest.useFakeTimers()
  fetchMock.mockImplementation(() => new Promise(() => undefined))
  const first = loadEmailLogo(admin, org(), APP)
  await jest.advanceTimersByTimeAsync(EMAIL_LOGO_WAIT_MS)
  expect(await first).toBeNull()
  expect(await loadEmailLogo(admin, org(), APP)).toBeNull()
  expect(fetchMock).toHaveBeenCalledTimes(1)
})
