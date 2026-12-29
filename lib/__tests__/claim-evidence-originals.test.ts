/**
 * Insurance claim evidence keeps the ORIGINAL file (no resize, EXIF intact) as its own object, while the shrunk JPEG stays the
 * display copy every screen / portal / claim email reads. Ordinary job photos keep shrinking and get one file.
 */
import fs from 'fs'
import { randomUUID } from 'crypto'
import path from 'path'

// jsdom has no crypto.randomUUID (the server code under test uses it)
if (!(globalThis.crypto as { randomUUID?: unknown } | undefined)?.randomUUID) Object.defineProperty(globalThis, 'crypto', { value: { randomUUID }, configurable: true })

jest.mock('@/lib/supabase/client', () => ({ createClientBrowser: () => ({}) }))
// The stored file's first bytes (lib/storage-head.ts reads them over the network): what each fake object really holds.
jest.mock('@/lib/storage-head', () => jest.requireActual('@/lib/test-helpers/storage-head-fake').fakeStorageHead)
import { FAKE_HEADS as HEADS, clearFakeHeads } from '@/lib/test-helpers/storage-head-fake'
const BYTES: Record<string, number[]> = {
  'image/jpeg': [0xff, 0xd8, 0xff, 0xe0],
  'image/heic': [0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63],
  'application/pdf': Array.from('%PDF-1.7').map((c) => c.charCodeAt(0)),
  'text/html': Array.from('<html><body>').map((c) => c.charCodeAt(0)),
}

import { documentImageMayShrink, shrinkFileForUpload } from '@/lib/photo-shrink'
import { shrinkQueuedPhoto } from '@/components/job/useJobPhotoQueue'
import { enqueuePhotos, flushPhotoQueue, memoryPhotoStore, type UploadSteps } from '@/lib/job-photo-queue'
import { finalizeJobPhotoUpload, MAX_PHOTO_BYTES, registerJobPhotoUpload } from '@/lib/job-photo-upload'

function decodeAs(width: number, height: number) {
  const g = globalThis as unknown as Record<string, unknown>
  g.createImageBitmap = jest.fn(async () => ({ width, height, close: () => {} }))
  const realCreate = document.createElement.bind(document)
  jest.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
    if (tag !== 'canvas') return realCreate(tag)
    return {
      width: 0, height: 0,
      getContext: () => ({ fillStyle: '', fillRect: () => {}, drawImage: () => {} }),
      toBlob: (cb: (b: Blob | null) => void, type?: string) => cb(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2, 1]), new Uint8Array(300_000)], { type })),
    } as unknown as HTMLCanvasElement
  }) as typeof document.createElement)
}
afterEach(() => {
  jest.restoreAllMocks()
  delete (globalThis as unknown as Record<string, unknown>).createImageBitmap
})

/** A phone-sized JPEG with an Exif block (date taken, GPS ref bytes) right after SOI. */
function phoneJpeg(name = 'IMG_0001.jpg') {
  const exif = new Uint8Array([0xff, 0xe1, 0x00, 0x10, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8])
  const body = new Uint8Array(6_000_000)
  const bytes = new Uint8Array(2 + exif.length + body.length)
  bytes.set([0xff, 0xd8], 0)
  bytes.set(exif, 2)
  bytes.set(body, 2 + exif.length)
  return new File([bytes], name, { type: 'image/jpeg' })
}

describe('shrinking helpers', () => {
  it('an ordinary photo still shrinks to one smaller file', async () => {
    decodeAs(4032, 3024)
    const f = phoneJpeg()
    const out = await shrinkFileForUpload(f)
    expect(out).not.toBe(f)
    expect(out.size).toBeLessThan(f.size)
  })
  it('documents: an insurance job keeps even plain "misc" pictures full size; paperwork already did', () => {
    expect(documentImageMayShrink('misc')).toBe(true)
    expect(documentImageMayShrink(null)).toBe(true)
    expect(documentImageMayShrink('misc', null, true)).toBe(false)
    expect(documentImageMayShrink('insurance')).toBe(false)
    expect(documentImageMayShrink('misc', 'signed_executed')).toBe(false)
  })
  it('shrinkQueuedPhoto: claim evidence gets a display copy AND keeps the original (with its own name); a retry does not overwrite the original', async () => {
    decodeAs(4032, 3024)
    const f = phoneJpeg('IMG_7.heic')
    const patch = await shrinkQueuedPhoto({ blob: f, filename: 'IMG_7.heic', mime: 'image/jpeg', keepOriginal: true })
    expect(patch?.original).toBe(f)
    expect(patch?.originalFilename).toBe('IMG_7.heic')
    expect(patch?.blob).not.toBe(f)
    expect(await shrinkQueuedPhoto({ blob: patch!.blob, filename: patch!.filename, mime: patch!.mime, keepOriginal: true, original: f })).toBeNull()
    const plain = await shrinkQueuedPhoto({ blob: f, filename: 'a.jpg', mime: 'image/jpeg' })
    expect(plain).not.toHaveProperty('original')
  })
})

describe('the phone queue uploads claim evidence as two files', () => {
  function harness(failDisplayOnce = false) {
    const calls: string[] = []
    const reg = (withOriginal?: boolean) => ({ photoId: 'p', storagePath: 'a/photos/p_x.jpg', bucket: 'files', signedUploadToken: 't', original: withOriginal ? { storagePath: 'a/photo-originals/p_x.heic', signedUploadToken: 'o' } : null })
    const seen = { register: [] as unknown[], display: [] as Blob[], original: [] as Blob[], finalize: [] as Record<string, unknown>[] }
    let failed = !failDisplayOnce
    const steps: UploadSteps = {
      register: async (_j, filename, opts) => { calls.push('register'); seen.register.push({ filename, ...opts }); return reg(opts?.withOriginal) },
      upload: async (_r, blob) => { if (!failed) { failed = true; throw new Error('storage said no') } seen.display.push(blob) },
      uploadOriginal: async (_r, blob) => { seen.original.push(blob) },
      finalize: async (_j, body) => { seen.finalize.push(body as Record<string, unknown>); return {} },
    }
    return { steps, seen }
  }
  const run = async (opts: { keepOriginal: boolean; width?: number; failDisplayOnce?: boolean; flushes?: number }) => {
    decodeAs(opts.width ?? 4032, opts.width ? 2000 : 3024)
    const store = memoryPhotoStore()
    const f = phoneJpeg('IMG_7.heic')
    await enqueuePhotos(store, [{ jobId: 'j', file: f, tag: 'final_front', workOrderId: null, filename: f.name, keepOriginal: opts.keepOriginal }])
    const h = harness(opts.failDisplayOnce)
    for (let i = 0; i < (opts.flushes ?? 1); i++) await flushPhotoQueue(store, h.steps, { jobId: 'j', prepare: shrinkQueuedPhoto })
    return { ...h, original: f, store }
  }
  it('flagged: shrunk display copy + the exact original to its own slot; finalize says so; register asks for the slot with the original name', async () => {
    const { seen, original } = await run({ keepOriginal: true })
    expect(seen.display).toHaveLength(1)
    expect(seen.display[0]).not.toBe(original)
    expect(seen.display[0].size).toBeLessThan(original.size)
    expect(seen.original).toEqual([original])
    expect(seen.register[0]).toMatchObject({ withOriginal: true, originalFilename: 'IMG_7.heic' })
    expect(seen.finalize[0]).toMatchObject({ original: true, original_is_display: false })
  })
  it('flagged but nothing needed shrinking: one file, finalize marks it as its own original', async () => {
    const store = memoryPhotoStore()
    const small = new File([new Uint8Array(50_000)], 'small.jpg', { type: 'image/jpeg' })
    decodeAs(800, 600)
    await enqueuePhotos(store, [{ jobId: 'j', file: small, tag: null, workOrderId: null, filename: 'small.jpg', keepOriginal: true }])
    const { steps, seen } = harness()
    await flushPhotoQueue(store, steps, { jobId: 'j', prepare: shrinkQueuedPhoto })
    expect(seen.original).toHaveLength(0)
    expect(seen.display).toEqual([small])
    expect(seen.register[0]).toMatchObject({ withOriginal: false })
    expect(seen.finalize[0]).toMatchObject({ original: true, original_is_display: true })
  })
  it('not flagged: one shrunk file and no evidence fields', async () => {
    const { seen } = await run({ keepOriginal: false })
    expect(seen.original).toHaveLength(0)
    expect(seen.register[0]).toEqual({ filename: 'IMG_7.jpg' })
    expect(seen.finalize[0]).not.toHaveProperty('original')
  })
  it('a failed display upload retries with the real original (never the shrunk copy as the original)', async () => {
    const { seen, original } = await run({ keepOriginal: true, failDisplayOnce: true, flushes: 2 })
    expect(seen.original).toEqual([original, original])
    expect(seen.finalize).toHaveLength(1)
    expect(seen.finalize[0]).toMatchObject({ original: true, original_is_display: false })
  })
  it('the flag is stored on the queued row (survives a reload), and only when set', async () => {
    const store = memoryPhotoStore()
    const f = phoneJpeg()
    await enqueuePhotos(store, [
      { jobId: 'j', file: f, tag: null, workOrderId: null, filename: 'a.jpg', keepOriginal: true },
      { jobId: 'j', file: f, tag: null, workOrderId: null, filename: 'b.jpg' },
    ])
    const rows = await store.list()
    expect(rows.find((r) => r.filename === 'a.jpg')?.keepOriginal).toBe(true)
    expect(rows.find((r) => r.filename === 'b.jpg')?.keepOriginal).toBeUndefined()
  })
})

/** A tiny storage + photos fake for the server side (register slots, finalize checks). */
function fakeAdmin(objects: Record<string, { size: number; mimetype: string }>, opts: { noOriginalColumn?: boolean } = {}) {
  const removed: string[] = []
  const inserted: Record<string, unknown>[] = []
  clearFakeHeads()
  for (const [p, m] of Object.entries(objects)) HEADS[p] = new Uint8Array(BYTES[m.mimetype] ?? [])
  const admin = {
    storage: {
      from: () => ({
        createSignedUploadUrl: async (p: string) => ({ data: { token: `tok:${p}` }, error: null }),
        list: async (folder: string, o: { search?: string }) => ({
          data: Object.entries(objects).filter(([path]) => path.startsWith(`${folder}/`) && path.slice(folder.length + 1).startsWith(o?.search ?? '')).map(([path, m]) => ({ name: path.slice(folder.length + 1), metadata: m })),
          error: null,
        }),
        remove: async (paths: string[]) => { removed.push(...paths); return { data: null, error: null } },
      }),
    },
    from: () => ({
      // Nothing saved for this file yet (lib/files/finalize-once.ts).
      select: () => { const q: Record<string, unknown> = { limit: async () => ({ data: [], error: null }) }; q.eq = () => q; return q },
      insert: (row: Record<string, unknown>) => ({
        select: () => ({
          single: async () => {
            if (opts.noOriginalColumn && 'original_path' in row) return { data: null, error: { message: 'column "original_path" of relation "photos" does not exist', code: '42703' } }
            inserted.push(row)
            return { data: row, error: null }
          },
        }),
      }),
    }),
  }
  return { admin: admin as never, removed, inserted }
}
const PID = '11111111-1111-4111-8111-111111111111'
const base = { orgId: 'o', jobId: 'j', photoId: PID, photoTag: 'final_front', mimeType: 'image/jpeg', fileSize: 1, uploadedBy: 'u', original: true }
const DISPLAY = `o/jobs/j/photos/${PID}_a.jpg`
const ORIGINAL = `o/jobs/j/photo-originals/${PID}_a.heic`

describe('server: register slots + finalize checks for originals', () => {
  it('register opens a second slot in its own folder only when asked, named after the original file', async () => {
    const { admin } = fakeAdmin({})
    const one = await registerJobPhotoUpload(admin, { orgId: 'o', jobId: 'j', filename: 'a.jpg' })
    expect('original' in one && one.original).toBeFalsy()
    const two = await registerJobPhotoUpload(admin, { orgId: 'o', jobId: 'j', filename: 'a.jpg', withOriginal: true, originalFilename: 'IMG 1.heic' })
    if ('error' in two) throw new Error('register failed')
    expect(two.original?.storagePath).toMatch(/^o\/jobs\/j\/photo-originals\/[0-9a-f-]{36}_IMG_1\.heic$/)
    expect(two.storagePath).toMatch(/\/photos\//)
  })
  it('finalize links the original: photos.storage_path stays the display copy, original_path is the original', async () => {
    const { admin, inserted } = fakeAdmin({ [DISPLAY]: { size: 900_000, mimetype: 'image/jpeg' }, [ORIGINAL]: { size: 6_000_000, mimetype: 'image/heic' } })
    const r = await finalizeJobPhotoUpload(admin, base)
    expect('photo' in r).toBe(true)
    expect(inserted[0]).toMatchObject({ storage_path: DISPLAY, original_path: ORIGINAL })
  })
  it('original that IS the display copy: original_path = storage_path', async () => {
    const { admin, inserted } = fakeAdmin({ [DISPLAY]: { size: 90_000, mimetype: 'image/jpeg' } })
    await finalizeJobPhotoUpload(admin, { ...base, originalIsDisplay: true })
    expect(inserted[0]).toMatchObject({ storage_path: DISPLAY, original_path: DISPLAY })
  })
  it('an ordinary photo gets no original_path', async () => {
    const { admin, inserted } = fakeAdmin({ [DISPLAY]: { size: 90_000, mimetype: 'image/jpeg' } })
    await finalizeJobPhotoUpload(admin, { ...base, original: false })
    expect(inserted[0]).not.toHaveProperty('original_path')
  })
  it('a missing original is refused (never saved as if it were there)', async () => {
    const { admin, inserted } = fakeAdmin({ [DISPLAY]: { size: 90_000, mimetype: 'image/jpeg' } })
    const r = await finalizeJobPhotoUpload(admin, base)
    expect(r).toMatchObject({ status: 400 })
    expect(inserted).toHaveLength(0)
  })
  it('over the size cap or not a picture/PDF: refused and the objects are removed', async () => {
    const big = fakeAdmin({ [DISPLAY]: { size: 900_000, mimetype: 'image/jpeg' }, [ORIGINAL]: { size: MAX_PHOTO_BYTES + 1, mimetype: 'image/heic' } })
    expect(await finalizeJobPhotoUpload(big.admin, base)).toMatchObject({ status: 400, error: expect.stringMatching(/too large/) })
    expect(big.removed).toEqual(expect.arrayContaining([ORIGINAL, DISPLAY]))
    const bad = fakeAdmin({ [DISPLAY]: { size: 100, mimetype: 'text/html' } })
    expect(await finalizeJobPhotoUpload(bad.admin, { ...base, original: false })).toMatchObject({ status: 400, error: expect.stringMatching(/pictures and PDFs/) })
    expect(bad.removed).toEqual([DISPLAY, `o/jobs/j/photo-previews/${PID}_a.jpg.jpg`]) // its list preview goes with it
    const pdf = fakeAdmin({ [DISPLAY]: { size: 100, mimetype: 'application/pdf' } })
    expect(await finalizeJobPhotoUpload(pdf.admin, { ...base, original: false })).toHaveProperty('photo')
  })
  it('before migration 202612020030 the photo is still saved, without the link', async () => {
    const { admin, inserted } = fakeAdmin({ [DISPLAY]: { size: 900_000, mimetype: 'image/jpeg' }, [ORIGINAL]: { size: 6_000_000, mimetype: 'image/heic' } }, { noOriginalColumn: true })
    expect(await finalizeJobPhotoUpload(admin, base)).toHaveProperty('photo')
    expect(inserted[0]).not.toHaveProperty('original_path')
  })
})

describe('which paths keep the original, and which deliberately do not (decision, see lib/photo-shrink.ts)', () => {
  const root = path.resolve(__dirname, '..', '..')
  const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8')
  it('sub work-done photos (4.5 MB multipart body), cost receipts and customer misc documents still shrink', () => {
    expect(read('app/subs/work-orders/WorkOrderCompletionModal.tsx')).toMatch(/shrinkFileForUpload\(workDonePhotos/)
    expect(read('components/ops/JobFileWorkspaceCard.tsx')).toMatch(/const file = await shrinkFileForUpload\(original\) \/\/ receipts/)
    expect(read('lib/customer-document-upload.ts')).toMatch(/documentImageMayShrink\(opts\.category\)/)
  })
  it('the claim package attaches the display copy (storage_path), never the original', () => {
    const pkg = read('lib/insurance-claims/package.ts')
    expect(pkg).toMatch(/storage_path/)
    expect(pkg).not.toMatch(/original_path/)
  })
})

describe('every upload surface of an insurance job passes the flag', () => {
  const root = path.resolve(__dirname, '..', '..')
  const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8')
  it('job page (photos & files + final photos), customer-file Files tab, crew page', () => {
    const job = read('app/ops/jobs/[id]/JobDetailClient.tsx')
    expect(job).toMatch(/<FinalPhotosCard[^>]*claimEvidence=\{job\.job_source === 'insurance'\}/)
    expect(job).toMatch(/sections=\{\['photos', 'documents'\]\}\s+claimEvidence=\{job\.job_source === 'insurance'\}/)
    expect(read('components/customer-file/TabBody.tsx')).toMatch(/<FilesPanel[^>]*claimEvidence=\{ctx\.job\.job_source === 'insurance'\}/)
    expect(read('components/customer-file/FilesPanel.tsx')).toMatch(/claimEvidence=\{props\.claimEvidence\}/)
    expect(read('components/ops/JobFileWorkspaceCard.tsx')).toMatch(/useJobPhotoQueue\(.*claimEvidence\)/)
    expect(read('components/ops/FinalPhotosCard.tsx')).toMatch(/useJobPhotoQueue\(.*claimEvidence\)/)
    expect(read('app/crew/[token]/page.tsx')).toMatch(/keepOriginal=\{keepOriginal\}/)
    const crew = read('app/crew/[token]/CrewPhotoCapture.tsx')
    expect(crew).toMatch(/const separate = keepOriginal && body !== file/)
    expect(crew).toMatch(/original_is_display: !separate/)
  })
})

describe('"Download original" link', () => {
  const root = path.resolve(__dirname, '..', '..')
  const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8')
  it('the photo list marks photos with a separate original, both cards pass it to the viewer, and the viewer shows the link', () => {
    expect(read('app/api/ops/jobs/[id]/photos/route.ts')).toMatch(/has_original: originalIds\.has\(p\.id\)/)
    expect(read('components/ops/FinalPhotosCard.tsx')).toMatch(/originalHref: p\.has_original \? jobPhotoOriginalUrl/)
    expect(read('components/ops/JobFileWorkspaceCard.tsx')).toMatch(/originalHref: p\.has_original \? jobPhotoOriginalUrl/)
    expect(read('components/PhotoLightbox.tsx')).toMatch(/Download original/)
    expect(read('lib/ops-job-photo-url.ts')).toMatch(/download\?original=1/)
  })
  it('the migration header says apply before the code', () => {
    expect(read('supabase/migrations/202612020030_photo_originals.sql').split('\n')[0]).toMatch(/APPLY BEFORE THE CODE/)
  })
})
