/**
 * @jest-environment node
 */
// The server reads a proposal's pictures only from this company's own files and Google's static map.
const drawn: Array<Record<string, any>> = []
jest.mock('@react-pdf/renderer', () => ({ renderToBuffer: async (el: { props: { data: Record<string, any> } }) => { drawn.push(el.props.data); return Buffer.from('%PDF') } }))
jest.mock('@/components/ProposalPDFv2', () => ({ __esModule: true, default: () => null }))
jest.mock('@/lib/org-logo-serve', () => ({ signedOrgImage: async () => null, fetchImageBytes: async () => null }))

import { PHOTO_NOT_ATTACHABLE, renderProposalPdfBuffer } from '@/lib/proposal-pdf-server'

const asked: string[] = []
const admin = { storage: { from: () => ({ download: async (p: string) => { asked.push(p); return { data: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])]), error: null } } }) } } as never
const render = (property: string) => renderProposalPdfBuffer(admin, 'o', { v: 1, theme: 'print', data: { photos: { property } } })
const href = (p: string) => `/api/files/object?path=${encodeURIComponent(p)}`

it("reads the company's own photo", async () => {
  expect((await render(href('proposals/o/p1/a.png'))).ok).toBe(true)
  expect(drawn.at(-1)!.photos.property).toMatch(/^data:image\/png;base64,/)
})
it.each(['http://169.254.169.254/latest', 'https://example.com/house.jpg', href('proposals/other/p1/a.png'), href('org/other/logo.png'), href('proposals/o/../other/a.png')])('refuses %s without reading it', async (url) => {
  asked.length = 0
  const fetchSpy = jest.spyOn(global, 'fetch')
  expect(await render(url)).toEqual({ ok: false, error: PHOTO_NOT_ATTACHABLE })
  expect(asked).toEqual([])
  expect(fetchSpy).not.toHaveBeenCalled()
  fetchSpy.mockRestore()
})

it('tries the satellite photo twice with the server key, then says so instead of leaving it out', async () => {
  process.env.GOOGLE_MAPS_API_KEY = 'server-key'
  const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('no', { status: 403 }))
  expect(await render('https://maps.googleapis.com/maps/api/staticmap?center=x&key=browser')).toMatchObject({ ok: false, photoFailed: true })
  expect(fetchSpy).toHaveBeenCalledTimes(2)
  expect(String(fetchSpy.mock.calls[0][0])).toContain('key=server-key')
  fetchSpy.mockRestore()
})
