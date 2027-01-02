/** Roof report screen: rebuild never drops photos, uploads start with the first one, offline words come back. */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import ReportBuilder from '@/components/inspection-report/ReportBuilder'
import { seedReportDoc, type ReportDoc } from '@/lib/inspection-report/types'

const mockNotify = jest.fn()
const mockProcess = jest.fn()
const mockUpload = jest.fn((..._a: unknown[]) => Promise.resolve({ ok: true, status: 200 }))
let mockPending: unknown[] = []
const mockStash = jest.fn(() => Promise.resolve())
jest.mock('@/components/ui/toast', () => ({ toast: (m: string) => mockNotify(m) }))
jest.mock('@/components/ui/confirm-dialog', () => ({ confirmDialog: async () => true }))
jest.mock('@/components/AddressAutocomplete', () => ({ __esModule: true, default: () => null }))
// the viewer shows its footer for the open photo, which is all these tests need of it
jest.mock('@/components/PhotoLightbox', () => ({
  __esModule: true,
  default: (p: { open: boolean; index: number; photos: { id: string }[]; footer: (e: { id: string }) => React.ReactNode }) => (p.open ? <div>{p.footer(p.photos[p.index])}</div> : null),
}))
jest.mock('@/hooks/useOrgFeatures', () => ({ useOrgTimeZone: () => 'America/New_York' }))
let mockViewer = 'ana'
jest.mock('@/lib/canvass-device', () => ({ pageViewerId: () => mockViewer }))
jest.mock('@/lib/supabase/client', () => ({ uploadToSignedUrl: jest.fn() }))
jest.mock('@/lib/inspection-report/image-client', () => ({ processFile: (f: File) => mockProcess(f), reencodeJpeg: jest.fn() }))
jest.mock('@/lib/inspection-report/pending-store', () => ({
  listPendingPhotos: async () => mockPending,
  removePendingPhoto: async () => {},
  stashPendingPhoto: () => mockStash(),
  uploadReportPhoto: (...a: unknown[]) => mockUpload(...a),
}))

const BASE = '2026-12-31T10:00:00.000Z'
const seed = seedReportDoc()
const withPhotos = (ids: string[]): ReportDoc => ({ ...seed, sections: seed.sections.map((s, i) => (i === 1 ? { ...s, photoIds: ids } : s)) })
const show = (doc: ReportDoc, pdf: string | null, photos: string[] = []) =>
  render(
    <ReportBuilder reportId="r" opportunityId="o" shareToken="t" pdfGeneratedAt={pdf} pdfSizeBytes={null} lastSentTo={null} updatedAt={BASE}
      initialDoc={doc} initialPhotos={photos.map((id) => ({ id, url: `u/${id}`, width: 1, height: 1 }))} customerEmail={null} companyShortName="Acme" />
  )

beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  mockPending = []
  mockViewer = 'ana'
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ updated_at: BASE }) })) as never
  URL.createObjectURL = () => 'blob:x'
  URL.revokeObjectURL = () => {}
  let n = 0
  Object.defineProperty(globalThis.crypto, 'randomUUID', { configurable: true, value: () => `photo-${++n}` })
})

it('rebuild is refused when a photo in the saved PDF is gone, even if others remain', async () => {
  show(withPhotos(['kept', 'cleaned']), BASE, ['kept'])
  await act(async () => { fireEvent.click(screen.getByText('Rebuild PDF')) })
  expect(mockNotify.mock.calls[0][0]).toMatch(/1 photo in this report can no longer be opened.*have not changed\. Use View, Share or Email/)
  expect((global.fetch as jest.Mock).mock.calls.filter(([u]) => String(u).includes('/pdf'))).toEqual([])
  expect(screen.queryByRole('button', { name: /Clear .* missing/ })).toBeNull() // clearing would let the rebuild drop them
})

it('the first photo is uploading while the second is still being read', async () => {
  mockProcess
    .mockResolvedValueOnce({ bytes: new Uint8Array([1]), width: 1, height: 1, takenAt: '2026-12-31T09:00:00' })
    .mockImplementationOnce(() => new Promise(() => {}))
  const { container } = show(seed, null)
  const input = container.querySelector('input[type=file][multiple]') as HTMLInputElement
  expect(input).toBeTruthy()
  await act(async () => { fireEvent.change(input, { target: { files: [new File(['a'], 'a.jpg', { type: 'image/jpeg' }), new File(['b'], 'b.jpg', { type: 'image/jpeg' })] } }) })
  await waitFor(() => expect(mockUpload).toHaveBeenCalledTimes(1))
})

it('photos and words typed offline come back on their side with their caption', async () => {
  const typed = { ...withPhotos(['p1']), captions: { p1: 'Front slope, north end' } }
  localStorage.setItem('arx-report-draft:ana:r:old', JSON.stringify({ baseDoc: seed, doc: typed, sent: [] }))
  mockPending = [{ photoId: 'p1', bytes: new Uint8Array([1]), width: 1, height: 1 }]
  show(seed, null)
  await waitFor(() => expect(screen.getByTestId('photo-count').textContent).toBe('1 photo: all sorted'))
  await waitFor(
    () => {
      const saved = (global.fetch as jest.Mock).mock.calls.filter(([, o]) => o?.method === 'PATCH').map(([, o]) => JSON.parse(o.body).doc)
      expect(saved[saved.length - 1]?.captions.p1).toBe('Front slope, north end')
      expect(saved[saved.length - 1]?.sections[1].photoIds).toEqual(['p1'])
    },
    { timeout: 4000 }
  )
})

const patched = () => (global.fetch as jest.Mock).mock.calls.filter(([, o]) => o?.method === 'PATCH').map(([, o]) => JSON.parse(o.body).doc as ReportDoc)

it('another person on the same phone never gets, sends or clears these words', async () => {
  const typed = { ...seed, cover: { ...seed.cover, note: 'Ana only' } }
  localStorage.setItem('arx-report-draft:ana:r:old', JSON.stringify({ baseDoc: seed, doc: typed, sent: [] }))
  mockViewer = 'ben'
  show(seed, null)
  await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
  expect(screen.queryByDisplayValue('Ana only')).toBeNull()
  expect(patched()).toEqual([])
  expect(localStorage.getItem('arx-report-draft:ana:r:old')).toContain('Ana only')
})

it('words that lost to someone else are shown to copy, and kept until the person says so', async () => {
  const mine = { ...seed, cover: { ...seed.cover, note: 'my note' } }
  const theirs = { ...seed, cover: { ...seed.cover, note: 'their note' } }
  localStorage.setItem('arx-report-draft:ana:r:old', JSON.stringify({ baseDoc: seed, doc: mine, sent: [] }))
  show(theirs, null)
  expect(await screen.findByDisplayValue('my note')).toBeTruthy()
  expect(localStorage.getItem('arx-report-kept:ana:r')).toContain('my note')
  fireEvent.click(screen.getByText('Done with these'))
  expect(localStorage.getItem('arx-report-kept:ana:r')).toBeNull()
})

it('reordering or deleting a side cannot get round the rebuild block', async () => {
  show(withPhotos(['a', 'cleaned', 'b']), BASE, ['a', 'b'])
  fireEvent.click(screen.getByRole('button', { name: 'Open photo 1' }))
  fireEvent.click(screen.getByRole('button', { name: 'Later' }))
  await waitFor(() => expect(patched().length).toBeGreaterThan(0), { timeout: 4000 })
  expect(patched().pop()!.sections[1].photoIds).toEqual(['b', 'cleaned', 'a'])
  fireEvent.click(screen.getByRole('button', { name: 'Front options' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete this side' })) })
  await act(async () => { fireEvent.click(screen.getByText('Rebuild PDF')) })
  expect(mockNotify.mock.calls.pop()?.[0]).toMatch(/1 photo in this report can no longer be opened/)
})

it('a photo added after the PDF that never uploaded can be cleared, and only that one', async () => {
  const doc = { ...withPhotos(['a', 'lost', 'cleaned']), addedAfterPdf: { lost: BASE } }
  show(doc, BASE, ['a'])
  await act(async () => { fireEvent.click(screen.getByText('Rebuild PDF')) })
  expect(mockNotify.mock.calls[0][0]).toMatch(/1 photo that is not in the saved PDF has not uploaded/)
  fireEvent.click(screen.getByRole('button', { name: 'Clear 1 missing entry' }))
  await waitFor(() => expect(patched().length).toBeGreaterThan(0), { timeout: 4000 })
  expect(patched().pop()!.sections[1].photoIds).toEqual(['a', 'cleaned'])
})

it('photos dragged onto a side move there', async () => {
  show({ ...seed, unsorted: ['a', 'b'] }, null, ['a', 'b'])
  const dataTransfer = { types: ['application/x-report-photos'], files: [], getData: () => JSON.stringify(['a', 'b']) }
  await act(async () => { fireEvent.drop(screen.getByTestId('side-2'), { dataTransfer }) })
  expect(screen.getByTestId('photo-count').textContent).toBe('2 photos: all sorted')
  await waitFor(() => expect(patched().length).toBeGreaterThan(0), { timeout: 4000 })
  expect(patched().pop()!.sections[2].photoIds).toEqual(['a', 'b'])
})

it('photos still being read are counted, warn on leaving, and hold a conflict reload', async () => {
  let release: () => void = () => {}
  mockProcess.mockImplementation((f: File) => (f.name === 'b.jpg' ? new Promise((r) => { release = () => r({ bytes: new Uint8Array(1), width: 1, height: 1 }) }) : Promise.resolve({ bytes: new Uint8Array(1), width: 1, height: 1 })))
  global.fetch = jest.fn(async (_u: string, o?: { method?: string }) => ({ ok: o?.method !== 'PATCH', status: o?.method === 'PATCH' ? 409 : 200, json: async () => ({ report: { doc: { ...seed, footerLine: 'theirs' }, doc_updated_at: 'x' } }) })) as never
  show(seed, null)
  const file = (n: string) => new File(['x'], n, { type: 'image/jpeg' })
  await act(async () => { fireEvent.change(screen.getByLabelText('Camera'), { target: { files: [file('a.jpg'), file('b.jpg')] } }) })
  expect(screen.getByTestId('photo-count').textContent).toBe('1 photo: 0 sorted, 1 left · reading 1 more')
  const leave = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(leave)
  expect(leave.defaultPrevented).toBe(true)
  await waitFor(() => expect(mockNotify).toHaveBeenCalledWith(expect.stringMatching(/reloads once your photos are read/)), { timeout: 4000 })
  await act(async () => { release() })
  expect(screen.getByTestId('photo-count').textContent).toBe('2 photos: 0 sorted, 2 left')
})

it('a phone whose storage never answers still reads the next photo', async () => {
  mockStash.mockImplementationOnce(() => new Promise<void>(() => {}))
  mockProcess.mockImplementation(async () => ({ bytes: new Uint8Array(1), width: 1, height: 1 }))
  show(seed, null)
  const file = (n: string) => new File(['x'], n, { type: 'image/jpeg' })
  await act(async () => { fireEvent.change(screen.getByLabelText('Camera'), { target: { files: [file('a.jpg'), file('b.jpg')] } }) })
  await waitFor(() => expect(screen.getByTestId('photo-count').textContent).toBe('2 photos: 0 sorted, 2 left'), { timeout: 8000 })
}, 15_000)
