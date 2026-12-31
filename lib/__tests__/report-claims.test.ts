/** Roof report: a new report claims nothing nobody checked; the date taken is kept and the place never is; default sections have captions. */
import { chipsForSection } from '@/lib/inspection-report/captions'
import { readTakenAt, stripPhotoMetadata } from '@/lib/inspection-report/photo-meta'
import { goneFromReport, keepUnsentFields, normalizeReportDoc, seedReportDoc } from '@/lib/inspection-report/types'
import { buildReportPdf } from '@/lib/inspection-report/pdf'

const seed = seedReportDoc()

it('a new report claims no damage, replacement, carrier review or adjuster', () => {
  const words = JSON.stringify([seed.cover.title, seed.cover.note, seed.summary])
  expect(words).not.toMatch(/hail|wind|crease|damage|replace|end of|service life|carrier|adjuster|claim|reinspection|granule|warrant/i)
  expect(words).toContain('grouped by side of the home.')
  expect(words).not.toContain('2026')
  expect(seed.dateOnBuild).toBe(true) // dated by the PDF, on the day it is built
  // the findings box is there to write in, and empty
  expect(seed.summary.blocks[1]).toMatchObject({ heading: '', body: '' })
  expect(seed.summary.requestItems.map((i) => [i.subhead, i.body])).toEqual([['', '']])
  expect(Object.values(seed.captions)).toEqual([])
})

it('a saved report keeps its own words', () => {
  const old = { ...seed, summary: { ...seed.summary, blocks: [{ id: 'b', heading: 'Hail Findings', body: 'Impacts consistent with hail were identified.' }], requestItems: [] } }
  expect(normalizeReportDoc(old).summary.blocks).toEqual(old.summary.blocks)
  expect(normalizeReportDoc(old).summary.requestItems).toEqual([])
})

it('an empty request draws nothing', async () => {
  const build = (doc: typeof seed) => buildReportPdf({ doc, hasPhoto: () => false, getPhotoJpeg: async () => null, companyShortName: 'Acme', quality: 0.8, maxSide: 1280 })
  const empty = await build(seed)
  const none = await build({ ...seed, summary: { ...seed.summary, requestItems: [] } })
  expect(Math.abs(empty.length - none.length)).toBeLessThan(40)
})

/** APP1 with IFD0 -> Exif IFD (DateTimeOriginal) and a GPS pointer entry. */
function jpegWithExif(date: string) {
  const t = new Uint8Array(100)
  const u16 = (o: number, v: number) => { t[o] = v & 255; t[o + 1] = v >> 8 }
  const u32 = (o: number, v: number) => { u16(o, v & 65535); u16(o + 2, v >>> 16) }
  t.set([0x49, 0x49, 0x2a, 0]); u32(4, 8)
  u16(8, 2); u16(10, 0x8769); u16(12, 4); u32(14, 1); u32(18, 40); u16(22, 0x8825); u16(24, 4); u32(26, 1); u32(30, 90)
  u16(40, 1); u16(42, 0x9003); u16(44, 2); u32(46, 20); u32(50, 60)
  t.set(Array.from(date, (c) => c.charCodeAt(0)), 60)
  const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...Array.from(t)]
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, body.length + 2, ...body, 0xff, 0xdb, 0, 3, 7, 0xff, 0xda, 1, 2, 0x45])
}

it('reads the date taken, and strips the block that holds the place', () => {
  const file = jpegWithExif('2026:12:31 10:22:05')
  expect(readTakenAt(file)).toBe('2026-12-31T10:22:05')
  expect(Array.from(stripPhotoMetadata(file))).toEqual([0xff, 0xd8, 0xff, 0xdb, 0, 3, 7, 0xff, 0xda, 1, 2, 0x45])
  expect(readTakenAt(stripPhotoMetadata(file))).toBeNull()
  expect(readTakenAt(new Uint8Array([1, 0x45, 2]))).toBeNull()
  const plain = new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0])
  expect(stripPhotoMetadata(plain)).toBe(plain)
})

it('the date taken survives saving, also from a page that has never heard of it', () => {
  const stored = { ...seed, takenAt: { p: '2026-12-31T10:22:05' } }
  expect(normalizeReportDoc(stored).takenAt).toEqual(stored.takenAt)
  const { takenAt: _gone, ...oldPage } = stored
  expect(keepUnsentFields(oldPage, normalizeReportDoc(oldPage), stored).takenAt).toEqual(stored.takenAt)
  expect(keepUnsentFields(seed, seed, stored).takenAt).toEqual({})
})

it('a placed or cover photo that is no longer there is named', () => {
  const doc = { ...seed, cover: { ...seed.cover, heroPhotoId: 'h' }, sections: [{ ...seed.sections[0], photoIds: ['a', 'h'] }], unsorted: ['u'] }
  expect(goneFromReport(doc, (id) => id === 'h')).toEqual(['a', 'u']) // unsorted counts too
  expect(goneFromReport(doc, () => true)).toEqual([])
})

it('ready-made captions show on every default section', () => {
  for (const s of seed.sections) {
    const chips = chipsForSection(s)
    expect(chips).not.toContain('Documented condition')
    expect(chips.length).toBeGreaterThan(2)
  }
})

it('the place is stripped past fill bytes and from a PNG, and a file-changed date is not a date taken', () => {
  const filled = new Uint8Array([0xff, 0xd8, 0xff, 0xff, 0xe1, 0, 4, 9, 9, 0xff, 0xda, 1])
  expect(Array.from(stripPhotoMetadata(filled))).toEqual([0xff, 0xd8, 0xff, 0xda, 1])
  const chunk = (type: string, data: number[]) => [0, 0, 0, data.length, ...Array.from(type, (c) => c.charCodeAt(0)), ...data, 1, 2, 3, 4]
  const sig = [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]
  const png = new Uint8Array([...sig, ...chunk('IHDR', [7]), ...chunk('eXIf', [8, 8]), ...chunk('iTXt', [9]), ...chunk('IEND', [])])
  expect(Array.from(stripPhotoMetadata(png))).toEqual([...sig, ...chunk('IHDR', [7]), ...chunk('IEND', [])])

  // IFD0 holds only DateTime (0x0132), no DateTimeOriginal
  const t = [0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x32, 1, 2, 0, 20, 0, 0, 0, 26, 0, 0, 0, 0, 0, 0, 0, ...Array.from('2026:01:01 00:00:00\0', (c) => c.charCodeAt(0))]
  expect(readTakenAt(new Uint8Array([0x45, 0x78, 0x69, 0x66, 0, 0, ...t]))).toBeNull()
})
