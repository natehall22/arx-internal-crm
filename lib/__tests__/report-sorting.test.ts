/** @jest-environment node */
/** Sorting a roof report's photos: none is ever lost, the appendix holds the rest, and each company gets its own colors. */
import { PDFDocument, PDFPage } from 'pdf-lib'
import { ORIGINAL_COLORS, reportColors } from '@/lib/inspection-report/colors'
import { contrast } from '@/lib/company-look'
import { buildReportPdf } from '@/lib/inspection-report/pdf'
import { blurScore, lookAlikes } from '@/lib/inspection-report/photo-flags'
import { addWords, allPhotoIds, countLine, groupByTime, moveTo, photoCounts, removePhotos, setStar, TO_SORT } from '@/lib/inspection-report/sorting'
import { keepUnsentFields, normalizeReportDoc, photosInSavedPdf, seedReportDoc, type ReportDoc } from '@/lib/inspection-report/types'

const JPEG = new Uint8Array(Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAeACgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDkaKKKxNQooooAKKKKACiiigAooooAKKKKAP/Z', 'base64'))
const seed = seedReportDoc()
const ids = Array.from({ length: 78 }, (_, i) => `p${i}`)
const waiting: ReportDoc = { ...seed, unsorted: ids, cover: { ...seed.cover, heroPhotoId: 'p0' } }
const [, front, back] = seed.sections.map((s) => s.id)

it('78 photos stay 78 whatever is moved, and what is left is said', () => {
  let d = moveTo(waiting, ids.slice(0, 60), front)
  expect(countLine(photoCounts(d))).toBe('78 photos: 60 sorted, 18 left')
  d = moveTo(moveTo(d, ids.slice(0, 10), back), ids.slice(5, 10), TO_SORT)
  d = moveTo(d, ids, 'no such side')
  expect(allPhotoIds(d).sort()).toEqual([...ids].sort())
  expect(countLine(photoCounts(moveTo(d, ids, back)))).toBe('78 photos: all sorted')
  expect(allPhotoIds(removePhotos(d, ['p0', 'p1']))).toHaveLength(76)
})

it('a pause of more than three minutes starts a new group; photos with no time come last', () => {
  const takenAt = { a: '2026-12-30T10:00:00', b: '2026-12-30T10:02:59', c: '2026-12-30T10:09:00' }
  expect(groupByTime(['x', 'c', 'b', 'a'], takenAt).map((g) => [g.time, g.ids])).toEqual([['10:00 AM', ['a', 'b']], ['10:09 AM', ['c']], ['', ['x']]])
})

it('words for many photos are added to what each already says', () => {
  const d = addWords({ ...waiting, captions: { p1: 'Mine' } }, ['p1', 'p2'], 'Vent boot')
  expect([d.captions.p1, d.captions.p2]).toEqual(['Mine; Vent boot', 'Vent boot'])
  expect(addWords(d, ['p1'], 'Vent boot').captions.p1).toBe('Mine; Vent boot')
})

it('only warns about a second look-alike and a picture with no edges', () => {
  expect(Array.from(lookAlikes(['a', 'b', 'c'], { a: { h: 'ff00ff00ff00ff00' }, b: { h: 'ff00ff00ff00ff01' }, c: { h: '00ff00ff00ff00ff' } }))).toEqual(['b'])
  expect(blurScore(new Array(100).fill(128), 10, 10)).toBe(0)
})

const pages = async (doc: ReportDoc) => {
  const bytes = await buildReportPdf({ doc: { ...doc, guide: { include: false } }, hasPhoto: () => true, getPhotoJpeg: async () => JPEG, companyShortName: 'Acme', quality: 0.8, maxSide: 1280 })
  return (await PDFDocument.load(bytes)).getPageCount()
}

it('starred photos get a page each and the rest share appendix pages', async () => {
  const sorted = moveTo(waiting, ids, front)
  const all = await pages(sorted)
  const starred = setStar(sorted, ids.slice(0, 6), true)
  expect(photoCounts(starred)).toMatchObject({ fullPages: 6, appendix: 72 })
  expect(all).toBe(2 + 39) // cover, summary, two to a page
  expect(await pages(starred)).toBe(2 + 3 + 6) // six starred on three pages, 72 small on six
  expect(await pages({ ...setStar(sorted, ids.slice(0, 3), true), captions: { p0: 'word '.repeat(200) } })).toBe(2 + 2 + 7) // long words: a page alone
})

it('the nightly cleanup counts appendix photos, and keeps the cover original', () => {
  const doc = setStar(moveTo({ ...waiting, unsorted: ids.slice(0, 4) }, ids.slice(0, 3), front), ['p1'], true)
  const report = { doc, doc_updated_at: '2026-12-01T00:00:00.000Z', pdf_storage_path: `o/r/pdf/v${Date.parse('2026-12-01T00:00:00.000Z')}/a.pdf`, pdf_photo_count: 3 }
  expect(photosInSavedPdf(report, ids.slice(0, 4).map((id) => ({ id }))).map((p) => p.id)).toEqual(['p1', 'p2'])
  expect(photosInSavedPdf({ ...report, pdf_photo_count: 2 }, [{ id: 'p1' }])).toEqual([])
})

it('stars, layout and warnings survive a reload and a page from before them', () => {
  const doc: ReportDoc = { ...setStar(waiting, ['p1'], true), layout: 'compact', flags: { p1: { soft: true } } }
  expect(normalizeReportDoc(doc)).toMatchObject({ starred: ['p1'], layout: 'compact', flags: { p1: { soft: true } } })
  const { starred, layout, flags, ...old } = doc
  expect(keepUnsentFields(old, normalizeReportDoc(old), doc)).toMatchObject({ starred, layout, flags })
  // a report saved before all this keeps the old pages: no layout, no stars
  const before = normalizeReportDoc({ ...old })
  expect([before.layout, before.starred]).toEqual([undefined, undefined])
})

it('the original company keeps its colors; another company gets its own, dark enough to read', () => {
  expect(reportColors({}, true)).toBe(ORIGINAL_COLORS)
  const other = reportColors({ look: { preset: 'precision' } }, false)
  for (const color of Object.values(other)) expect(Object.values(ORIGINAL_COLORS)).not.toContain(color.toLowerCase() === '#ffffff' ? '' : color)
  expect(contrast(other.button, other.buttonInk)).toBeGreaterThanOrEqual(7)
  expect(contrast(other.dark, other.accent)).toBeGreaterThanOrEqual(4.5)
})

it('an Undo never brings a deleted photo back', () => {
  const d = removePhotos(moveTo(waiting, ['p1', 'p2'], front), ['p1'])
  expect(allPhotoIds(moveTo(d, ['p1', 'p2'], TO_SORT))).not.toContain('p1')
})

it('words too long for the page carry on to the next one: every word is drawn, on the page', async () => {
  const words = (tag: string, n: number) => Array.from({ length: n }, (_, i) => `${tag}${i}`)
  const drawn = jest.spyOn(PDFPage.prototype, 'drawText')
  const sorted = moveTo(waiting, ['p1', 'p2'], front)
  const docs: ReportDoc[] = [
    { ...sorted, captions: { p1: words('full', 300).join(' ') } }, // an older report's page
    { ...setStar(sorted, ['p1'], true), layout: 'compact', captions: { p1: words('full', 300).join(' '), p2: words('small', 900).join(' ') } },
  ]
  for (const doc of docs) {
    drawn.mockClear()
    await pages(doc)
    const seen = new Set(drawn.mock.calls.filter(([, o]) => (o?.y ?? 0) >= 44).flatMap(([t]) => String(t).split(' ')))
    const all = Object.values(doc.captions).join(' ').split(' ')
    expect(all.filter((w) => !seen.has(w))).toEqual([])
  }
  drawn.mockRestore()
})
