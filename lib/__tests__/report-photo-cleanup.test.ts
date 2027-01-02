/** @jest-environment node */
/** Roof report originals go only when the photo is certainly in a PDF that is really in storage (Nathan 2026-12-28). */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

let mockDb: ReturnType<typeof createFakeDb>
let mockFiles: Set<string>
let mockRemoveFails = false
const mockStorage = {
  from: () => ({
    list: async (folder: string, o: { search: string }) => ({ data: Array.from(mockFiles).filter((f) => f === `${folder}/${o.search}`).map(() => ({ name: o.search, metadata: { size: 9 } })), error: null }),
    remove: async (paths: string[]) => (mockRemoveFails ? { error: { message: 'down' } } : (paths.forEach((p) => mockFiles.delete(p)), { error: null })),
    createSignedUrl: async () => ({ data: { signedUrl: 'u' } }),
  }),
}
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => Object.assign(mockDb.client as object, { storage: mockStorage }) }))
jest.mock('@/lib/files/signed-upload', () => ({ signedUploadTokenForPath: async () => ({ token: 't' }) }))
const mockSweep = jest.fn(async () => 0)
jest.mock('@/lib/trade-papers-db', () => ({ sweepAbandonedPapers: () => mockSweep() }))
jest.mock('@/lib/cron-auth', () => ({ verifyCronSecret: () => null }))
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ profile: { id: 'u', org_id: 'o', role: 'owner' } }) }))

import { NextRequest } from 'next/server'
import { GET as cleanup } from '@/app/api/cron/cleanup-report-photos/route'
import { POST as pdf } from '@/app/api/inspection-reports/[id]/pdf/route'
import { orderedPhotoIds } from '@/lib/inspection-report/pdf'
import { photosInSavedPdf } from '@/lib/inspection-report/types'

const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString()
const SAVED = day(41)
const PDF = `o/r/pdf/v${Date.parse(SAVED)}/a.pdf`
const doc = (placed: string[], over: object = {}) => ({ cover: { heroPhotoId: null }, sections: [{ photoIds: placed.slice(0, 1) }, { photoIds: placed.slice(1) }], unsorted: [], ...over })

function seed(report: Record<string, unknown> = {}, ids = ['p1', 'p2'], photo: Record<string, unknown> = {}) {
  mockRemoveFails = false
  mockFiles = new Set([PDF, ...ids.map((i) => `o/r/photos/${i}.jpg`)])
  mockDb = createFakeDb({
    opportunities: [{ id: 'd', org_id: 'o' }],
    inspection_reports: [{ id: 'r', org_id: 'o', opportunity_id: 'd', doc: doc(['p1', 'p2']), doc_updated_at: SAVED, pdf_storage_path: PDF, pdf_photo_count: 2, pdf_generated_at: day(40), updated_at: day(40), ...report }],
    inspection_report_photos: ids.map((id) => ({ id, org_id: 'o', report_id: 'r', storage_path: `o/r/photos/${id}.jpg`, created_at: day(45), ...photo })),
  })
}
const run = async () => {
  const res = await cleanup(new NextRequest('https://crm.example/api/cron/cleanup-report-photos'))
  return { status: res.status, body: await res.json(), left: mockDb.tables.inspection_report_photos.map((p) => p.id) }
}
beforeEach(() => void jest.spyOn(console, 'error').mockImplementation(() => undefined))

it('photos in a saved PDF go after 30 days; the PDF stays', async () => {
  seed()
  expect(await run()).toEqual({ status: 200, body: { deleted: 2, reports: 1, abandonedPapers: 0 }, left: [] })
  expect(Array.from(mockFiles)).toEqual([PDF])
})

it.each([
  ['no PDF was ever made, however old', () => seed({ pdf_storage_path: null, pdf_photo_count: null, pdf_generated_at: null, updated_at: day(400) }, ['p1', 'p2'], { created_at: day(400) })],
  ['the PDF is not in storage', () => { seed(); mockFiles.delete(PDF) }],
  ['one photo was swapped for another while the PDF was built: same count', () => seed({ doc: doc(['p1', 'p2']), doc_updated_at: day(40.5) })],
  ['a PDF from before versions were kept', () => { seed({ pdf_storage_path: 'o/r/pdf/a.pdf' }); mockFiles.add('o/r/pdf/a.pdf') }],
  ['the report changed after the PDF', () => seed({ doc_updated_at: day(39) })],
  ['one photo did not load into the PDF', () => seed({ pdf_photo_count: 1 })],
  ['an old PDF with no photo count', () => seed({ pdf_photo_count: null })],
  ['the report was touched in the last 30 days', () => seed({ updated_at: day(3) })],
])('kept: %s', async (_why, set) => {
  set()
  expect((await run()).left).toEqual(['p1', 'p2'])
})

it('one half failing never skips the other, and the job still ends in an error', async () => {
  seed()
  mockSweep.mockRejectedValueOnce(new Error('down'))
  expect(await run()).toMatchObject({ status: 500, body: { deleted: 2 }, left: [] })
  seed()
  const client = mockDb.client as unknown as { from: (t: string) => unknown }
  const from = client.from.bind(client)
  client.from = (t: string) => { if (t === 'inspection_report_photos') throw new Error('down'); return from(t) }
  mockSweep.mockClear()
  expect((await cleanup(new NextRequest('https://crm.example/api/cron/cleanup-report-photos'))).status).toBe(500)
  expect(mockSweep).toHaveBeenCalledTimes(1)
})

it('unsorted photos and the cover photo stay, the placed ones go', async () => {
  seed({ doc: doc(['p1', 'p2'], { unsorted: ['loose'], cover: { heroPhotoId: 'hero' } }) }, ['p1', 'p2', 'loose', 'hero', 'orphan'])
  expect((await run()).left).toEqual(['loose', 'hero', 'orphan'])
})

it('storage refuses: the photo rows stay with their files', async () => {
  seed()
  mockRemoveFails = true
  expect((await run()).left).toEqual(['p1', 'p2'])
})

it('the count it compares with is the one the builder saves (orderedPhotoIds)', () => {
  const d = doc(['p1', 'hero', 'p2'], { cover: { heroPhotoId: 'hero' } })
  const count = orderedPhotoIds(d as never, () => true).length
  const report = { doc: d, doc_updated_at: SAVED, pdf_storage_path: PDF, pdf_photo_count: count, pdf_generated_at: day(1) }
  expect(photosInSavedPdf(report, [{ id: 'p1', created_at: day(2) }, { id: 'hero', created_at: day(2) }]).map((p) => p.id)).toEqual(['p1'])
})

const finalize = (photo_count: number) => {
  mockFiles.add('o/r/pdf/b.pdf')
  return pdf(new NextRequest('https://crm.example/api', { method: 'POST', body: JSON.stringify({ stage: 'finalize', path: 'o/r/pdf/b.pdf', photo_count }) }), { params: { id: 'r' } })
}
it('a new PDF replaces the old one while the originals are on file; after the cleanup the old PDF is the only copy and stays', async () => {
  seed({ pdf_generated_at: day(2) })
  expect((await finalize(2)).status).toBe(200)
  expect(mockFiles.has(PDF)).toBe(false)
  seed()
  await run()
  expect((await finalize(0)).status).toBe(409) // fewer photos than the report places
  expect(mockFiles.has(PDF)).toBe(true)
  // Two new photos after the cleanup: as many on file as the old PDF held, and still not the same ones.
  seed({}, ['p3', 'p4'])
  expect((await finalize(2)).status).toBe(200)
  expect(mockFiles.has(PDF)).toBe(true)
})
it('the PDF is filed under the report version it was built from; a phone that sends none gets no version', async () => {
  seed()
  const register = async (doc_version?: string) => (await (await pdf(new NextRequest('https://crm.example/api', { method: 'POST', body: JSON.stringify({ stage: 'register', slug: 's', doc_version }) }), { params: { id: 'r' } })).json()).path as string
  expect(await register(SAVED)).toContain(`o/r/pdf/v${Date.parse(SAVED)}/`)
  expect(await register(SAVED.replace('Z', '+00:00'))).toContain(`o/r/pdf/v${Date.parse(SAVED)}/`)
  expect(await register()).toMatch(/^o\/r\/pdf\/[0-9a-f]{8}_/)
  expect(await register('../../x')).toMatch(/^o\/r\/pdf\/[0-9a-f]{8}_/)
})

it('the server refuses a rebuild holding fewer photos than the saved report places, whatever the rows say', async () => {
  seed({ pdf_generated_at: day(2), doc: doc(['p1', 'hero', 'p2'], { cover: { heroPhotoId: 'hero' } }) }) // cover not counted
  const res = await finalize(1)
  expect(res.status).toBe(409)
  expect((await res.json()).error).toMatch(/holds 1 of the report's 2 photos/)
  expect(mockFiles.has(PDF)).toBe(true)
  expect(mockFiles.has('o/r/pdf/b.pdf')).toBe(false)
  expect(mockDb.tables.inspection_reports[0].pdf_storage_path).toBe(PDF)
  expect((await finalize(2)).status).toBe(200) // rows may lag (still uploading): only the saved doc counts
})

it('the first PDF of a report is not held to that', async () => {
  seed({ pdf_storage_path: null, pdf_generated_at: null })
  expect((await finalize(1)).status).toBe(200)
})

it('photos left out of a new PDF are noted against its time, and the saved version stays the one the PDF was built from', async () => {
  seed({ pdf_storage_path: null, pdf_generated_at: null, doc: doc(['p1', 'p2'], { unsorted: ['lost'] }) })
  mockFiles.add('o/r/pdf/b.pdf')
  const res = await pdf(new NextRequest('https://crm.example/api', { method: 'POST', body: JSON.stringify({ stage: 'finalize', path: 'o/r/pdf/b.pdf', photo_count: 2, left_out: ['lost'] }) }), { params: { id: 'r' } })
  const { generated_at } = await res.json()
  const saved = mockDb.tables.inspection_reports[0] as { doc: { addedAfterPdf: object }; doc_updated_at: string }
  expect(saved.doc.addedAfterPdf).toEqual({ lost: generated_at })
  expect(saved.doc_updated_at).toBe(SAVED)
})

it('a rebuild of a compact report must hold the cover photo too, where it sits on a side', async () => {
  seed({ pdf_generated_at: day(2), doc: doc(['p1', 'hero', 'p2'], { layout: 'compact', cover: { heroPhotoId: 'hero' } }) })
  expect((await finalize(2)).status).toBe(409)
  expect((await finalize(3)).status).toBe(200)
})
