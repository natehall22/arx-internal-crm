/** Insurance claim evidence uploads the ORIGINAL file (no resize, EXIF intact); ordinary job photos keep shrinking. */
import fs from 'fs'
import path from 'path'

jest.mock('@/lib/supabase/client', () => ({ createClientBrowser: () => ({}) }))

import { documentImageMayShrink, shrinkFileForUpload } from '@/lib/photo-shrink'
import { shrinkQueuedPhoto } from '@/components/job/useJobPhotoQueue'
import { enqueuePhotos, flushPhotoQueue, memoryPhotoStore, type UploadSteps } from '@/lib/job-photo-queue'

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

describe('keepOriginal', () => {
  it('shrinkFileForUpload returns the very same File (original bytes, name, type, EXIF) and never decodes it', async () => {
    decodeAs(4032, 3024)
    const f = phoneJpeg()
    const out = await shrinkFileForUpload(f, { keepOriginal: true })
    expect(out).toBe(f)
    expect((globalThis as unknown as { createImageBitmap: jest.Mock }).createImageBitmap).not.toHaveBeenCalled()
  })
  it('an ordinary job photo still shrinks', async () => {
    decodeAs(4032, 3024)
    const f = phoneJpeg()
    const out = await shrinkFileForUpload(f)
    expect(out).not.toBe(f)
    expect(out.size).toBeLessThan(f.size)
    expect(await shrinkFileForUpload(f, { keepOriginal: false })).not.toBe(f)
  })
  it('a HEIC original stays HEIC under keepOriginal (no .jpg conversion)', async () => {
    decodeAs(4032, 3024)
    const heic = new File([new Uint8Array(5_000_000)], 'IMG_9.heic', { type: 'image/heic' })
    expect(await shrinkFileForUpload(heic, { keepOriginal: true })).toBe(heic)
  })
  it('documents: a claim job keeps even plain "misc" pictures full size; paperwork already did', () => {
    expect(documentImageMayShrink('misc')).toBe(true)
    expect(documentImageMayShrink(null)).toBe(true)
    expect(documentImageMayShrink('misc', null, true)).toBe(false)
    expect(documentImageMayShrink('insurance')).toBe(false)
    expect(documentImageMayShrink('misc', 'signed_executed')).toBe(false)
  })
})

describe('the phone queue carries the claim-evidence flag with each photo', () => {
  const run = async (keepOriginal: boolean) => {
    decodeAs(4032, 3024)
    const store = memoryPhotoStore()
    const f = phoneJpeg()
    await enqueuePhotos(store, [{ jobId: 'j', file: f, tag: 'final_front', workOrderId: null, filename: f.name, keepOriginal }])
    const sent: Array<{ blob: Blob; mime: string | null }> = []
    const steps: UploadSteps = {
      register: async () => ({ photoId: 'p', storagePath: 'a/b', bucket: 'files', signedUploadToken: 't' }),
      upload: async (_r, blob, mime) => { sent.push({ blob, mime }) },
      finalize: async () => ({}),
    }
    await flushPhotoQueue(store, steps, { jobId: 'j', prepare: shrinkQueuedPhoto })
    return { sent, original: f }
  }
  it('flagged: the exact original blob is uploaded', async () => {
    const { sent, original } = await run(true)
    expect(sent).toHaveLength(1)
    expect(sent[0].blob).toBe(original)
    expect(sent[0].mime).toBe('image/jpeg')
  })
  it('not flagged: the shrunk copy is uploaded', async () => {
    const { sent, original } = await run(false)
    expect(sent[0].blob).not.toBe(original)
    expect(sent[0].blob.size).toBeLessThan(original.size)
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

describe('every upload surface of an insurance job passes the flag', () => {
  const root = path.resolve(__dirname, '..', '..')
  const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8')
  it('job page (photos & files + final photos), customer-file Files tab, crew page', () => {
    const job = read('app/ops/jobs/[id]/JobDetailClient.tsx')
    expect(job).toMatch(/<FinalPhotosCard[^>]*claimEvidence=\{job\.job_source === 'insurance'\}/)
    expect(job).toMatch(/sections=\{v2 \? \['photos', 'documents'\] : undefined\}\s+claimEvidence=\{job\.job_source === 'insurance'\}/)
    expect(read('components/customer-file/TabBody.tsx')).toMatch(/<FilesPanel[^>]*claimEvidence=\{ctx\.job\.job_source === 'insurance'\}/)
    expect(read('components/customer-file/FilesPanel.tsx')).toMatch(/claimEvidence=\{props\.claimEvidence\}/)
    expect(read('components/ops/JobFileWorkspaceCard.tsx')).toMatch(/useJobPhotoQueue\(.*claimEvidence\)/)
    expect(read('components/ops/FinalPhotosCard.tsx')).toMatch(/useJobPhotoQueue\(.*claimEvidence\)/)
    expect(read('app/crew/[token]/page.tsx')).toMatch(/keepOriginal=\{keepOriginal\}/)
    expect(read('app/crew/[token]/CrewPhotoCapture.tsx')).toMatch(/shrinkFileForUpload\(file, \{ keepOriginal \}\)/)
  })
})
