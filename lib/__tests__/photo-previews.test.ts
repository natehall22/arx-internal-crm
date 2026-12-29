/**
 * Small photo previews: where they live, the upload being best effort and last (old queued photos too), stray previews
 * counted, removal with the photo, ONE batch signing call with fallback, and no signing outside the company.
 */
import { randomUUID } from 'crypto'

if (!(globalThis.crypto as { randomUUID?: unknown } | undefined)?.randomUUID) Object.defineProperty(globalThis, 'crypto', { value: { randomUUID }, configurable: true })

jest.mock('@/lib/storage-head', () => jest.requireActual('@/lib/test-helpers/storage-head-fake').fakeStorageHead)
import { FAKE_HEADS as HEADS, clearFakeHeads } from '@/lib/test-helpers/storage-head-fake'
const mockUpload = jest.fn()
jest.mock('@/lib/supabase/client', () => ({ uploadToSignedUrl: (...a: unknown[]) => mockUpload(...a) }))

import { PREVIEW_MAX_BYTES, photoPreviewPath } from '@/lib/files/photo-preview'
import { countOrphanPreviews, signPhotoPreviews } from '@/lib/files/photo-preview-db'
import { finalizeJobPhotoUpload, registerJobPhotoUpload, registerVisitPhotoUpload } from '@/lib/job-photo-upload'
import { enqueuePhotos, flushPhotoQueue, memoryPhotoStore, type UploadSteps } from '@/lib/job-photo-queue'
import { makePhotoPreview } from '@/lib/photo-shrink'
import { PREVIEW_TIMEOUT_MS, uploadPhotoPreview } from '@/lib/photo-preview-upload'

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0])
const HTML = new Uint8Array(Array.from('<html><body>').map((c) => c.charCodeAt(0)))

/** jsdom can't decode pictures: a canvas whose JPEG size depends on the quality asked for. */
function canvasMaking(sizeFor: (quality: number, width: number) => number, width = 4032, height = 3024) {
  const drawn: Array<[number, number, number]> = []
  ;(globalThis as unknown as Record<string, unknown>).createImageBitmap = jest.fn(async () => ({ width, height, close: () => {} }))
  const real = document.createElement.bind(document)
  jest.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
    if (tag !== 'canvas') return real(tag)
    const c = {
      width: 0, height: 0,
      getContext: () => ({ fillRect: () => {}, drawImage: () => {} }),
      toBlob: (cb: (b: Blob) => void, type: string, q: number) => { drawn.push([c.width, c.height, q]); cb(new Blob([new Uint8Array(sizeFor(q, c.width))], { type })) },
    }
    return c as unknown as HTMLCanvasElement
  }) as typeof document.createElement)
  return drawn
}
afterEach(() => {
  jest.restoreAllMocks()
  mockUpload.mockReset()
  delete (globalThis as unknown as Record<string, unknown>).createImageBitmap
})
const photo = (size = 900_000, type = 'image/jpeg') => new Blob([new Uint8Array(size)], { type })

describe('where a preview lives', () => {
  it('a sibling folder of the photo, for job and visit photos only', () => {
    expect(photoPreviewPath('o/jobs/j/photos/p_a.jpg')).toBe('o/jobs/j/photo-previews/p_a.jpg.jpg')
    expect(photoPreviewPath('o/visits/v/photos/p_a.heic')).toBe('o/visits/v/photo-previews/p_a.heic.jpg')
    for (const p of ['o/jobs/j/photo-originals/p_a.jpg', 'o/jobs/j/documents/a.jpg', 'o/jobs/../photos/a.jpg', 'org/o/quotes/a.jpg', '', null, undefined]) expect(photoPreviewPath(p)).toBeNull()
  })
})

describe('making the preview', () => {
  it('480 px long edge at quality 0.7', async () => {
    const drawn = canvasMaking(() => 30_000)
    expect((await makePhotoPreview(photo()))?.size).toBe(30_000)
    expect(drawn).toEqual([[480, 360, 0.7]])
  })
  it('a busy picture steps down until it is under the target', async () => {
    const drawn = canvasMaking((q) => (q > 0.6 ? 90_000 : 55_000))
    expect((await makePhotoPreview(photo()))?.size).toBe(55_000)
    expect(drawn.map((d) => d[2])).toEqual([0.7, 0.55])
  })
  it('none for a PDF, an undecodable picture, or a picture already smaller', async () => {
    canvasMaking(() => 30_000)
    expect(await makePhotoPreview(photo(900_000, 'application/pdf'))).toBeNull()
    expect(await makePhotoPreview(photo(10_000))).toBeNull()
    ;(globalThis as unknown as Record<string, unknown>).createImageBitmap = jest.fn(async () => { throw new Error('HEIC') })
    expect(await makePhotoPreview(photo(900_000, 'image/heic'))).toBeNull()
  })
  it('the cap covers the decode too, and a late decode uploads nothing', async () => {
    canvasMaking(() => 30_000)
    let decoded: (v: unknown) => void = () => {}
    ;(globalThis as unknown as Record<string, unknown>).createImageBitmap = jest.fn(() => new Promise((r) => { decoded = r }))
    jest.useFakeTimers()
    try {
      const done = uploadPhotoPreview('b', { storagePath: 'x', signedUploadToken: 't' }, photo())
      await jest.advanceTimersByTimeAsync(PREVIEW_TIMEOUT_MS)
      await expect(done).resolves.toBe(false)
      decoded({ width: 4032, height: 3024, close: () => {} })
      await jest.advanceTimersByTimeAsync(10)
      expect(mockUpload).not.toHaveBeenCalled()
    } finally {
      jest.useRealTimers()
    }
  })
  it('the upload never throws and does nothing without a slot', async () => {
    canvasMaking(() => 30_000)
    mockUpload.mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(uploadPhotoPreview('b', { storagePath: 'x', signedUploadToken: 't' }, photo())).resolves.toBe(true)
    expect(mockUpload).toHaveBeenCalledTimes(1)
    await uploadPhotoPreview('b', undefined, photo())
    expect(mockUpload).toHaveBeenCalledTimes(1)
  })
})

describe('the phone queue', () => {
  const slot = { storagePath: 'o/jobs/j/photo-previews/a.jpg.jpg', signedUploadToken: 'pt' }
  const reg = { photoId: 'p', storagePath: 'o/jobs/j/photos/a.jpg', bucket: 'b', signedUploadToken: 't' }
  function steps(over: Partial<UploadSteps> = {}) {
    const log: string[] = []
    const s: UploadSteps = {
      register: async () => { log.push('register'); return { ...reg, preview: slot } },
      upload: async () => { log.push('upload') },
      uploadPreview: async (r) => { log.push(r.preview ? 'preview' : 'no-slot') },
      finalize: async () => { log.push('finalize'); return {} },
      ...over,
    }
    return { s, log }
  }
  const queue = async () => {
    const store = memoryPhotoStore()
    await enqueuePhotos(store, [{ jobId: 'j', file: new File(['x'], 'a.jpg', { type: 'image/jpeg' }), tag: null, workOrderId: null, filename: 'a.jpg' }])
    return store
  }
  it('photo, then finalize, then preview', async () => {
    const { s, log } = steps()
    await flushPhotoQueue(await queue(), s)
    expect(log).toEqual(['register', 'upload', 'finalize', 'preview'])
  })
  it('a failed preview still saves the photo, with no attempt counted', async () => {
    const store = await queue()
    const { s, log } = steps({ uploadPreview: async () => { throw new Error('storage said no') } })
    expect(await flushPhotoQueue(store, s)).toMatchObject({ uploaded: 1, failed: 0, remaining: 0 })
    expect(log).toContain('finalize')
  })
  it('page dies during the preview: the photo is already recorded, off the queue and announced', async () => {
    const store = await queue()
    const { s, log } = steps({ uploadPreview: () => new Promise<boolean>(() => {}) }) // never comes back
    const onUploaded = jest.fn()
    void flushPhotoQueue(store, s, { onUploaded })
    await new Promise((r) => setTimeout(r, 20))
    expect(log).toEqual(['register', 'upload', 'finalize'])
    expect(await store.list()).toEqual([])
    expect(onUploaded).toHaveBeenCalledTimes(1)
  })
  it('one timed-out preview skips the rest of that run; every photo still goes up', async () => {
    const store = await queue()
    await enqueuePhotos(store, [{ jobId: 'j', file: new File(['y'], 'b.jpg', { type: 'image/jpeg' }), tag: null, workOrderId: null, filename: 'b.jpg' }])
    const uploadPreview = jest.fn(async () => false)
    expect(await flushPhotoQueue(store, steps({ uploadPreview }).s)).toMatchObject({ uploaded: 2, remaining: 0 })
    expect(uploadPreview).toHaveBeenCalledTimes(1)
  })
  it('a photo queued and registered by the old page (no preview in its stored slot) still uploads', async () => {
    const store = await queue()
    const [q] = await store.list()
    await store.update(q.id, { reg })
    const { s, log } = steps()
    expect(await flushPhotoQueue(store, s)).toMatchObject({ uploaded: 1, remaining: 0 })
    expect(log).toEqual(['upload', 'finalize', 'no-slot'])
  })
})

function fakeAdmin(objects: Record<string, { size: number; mimetype: string; head?: Uint8Array }> = {}, opts: { signFails?: boolean; insertError?: boolean } = {}) {
  const removed: string[] = []
  const signCalls: string[][] = []
  clearFakeHeads()
  for (const [p, m] of Object.entries(objects)) HEADS[p] = m.head ?? JPEG
  const admin = {
    storage: {
      from: () => ({
        createSignedUploadUrl: async (p: string) => (opts.signFails && p.includes('photo-previews') ? { data: null, error: { message: 'no' } } : { data: { token: `tok:${p}` }, error: null }),
        list: async (folder: string, o: { search?: string }) => ({ data: Object.entries(objects).filter(([p]) => p.startsWith(`${folder}/`) && p.slice(folder.length + 1).startsWith(o?.search ?? '')).map(([p, m]) => ({ name: p.slice(folder.length + 1), metadata: m })), error: null }),
        remove: async (paths: string[]) => { removed.push(...paths); return { data: null, error: null } },
        // What storage answers for a batch: a missing object is an item with an error and no link, not a failed call.
        createSignedUrls: async (paths: string[]) => { signCalls.push(paths); return { data: paths.map((p) => (objects[p] ? { path: p, error: null, signedUrl: `signed:${p}` } : { path: p, error: 'Either the object does not exist or you do not have access to it', signedUrl: null })), error: null } },
      }),
    },
    from: () => ({ select: () => { const q: Record<string, unknown> = { limit: async () => ({ data: [], error: null }) }; q.eq = () => q; return q }, insert: (row: unknown) => ({ select: () => ({ single: async () => (opts.insertError ? { data: null, error: { message: 'boom', code: '23514' } } : { data: row, error: null }) }) }) }),
  }
  return { admin: admin as never, removed, signCalls }
}

const PID = '11111111-1111-4111-8111-111111111111'
const MAIN = `o/jobs/j/photos/${PID}_a.jpg`
const PREVIEW = photoPreviewPath(MAIN) as string
const args = { orgId: 'o', jobId: 'j', photoId: PID, photoTag: null, mimeType: 'image/jpeg', fileSize: 1, uploadedBy: 'u' }
const main = { size: 900_000, mimetype: 'image/jpeg' }

describe('server: slot, check and removal', () => {
  it('register gives a second token for a path the server derived (job and visit)', async () => {
    const { admin } = fakeAdmin()
    for (const r of [await registerJobPhotoUpload(admin, { orgId: 'o', jobId: 'j', filename: '../../x.jpg' }), await registerVisitPhotoUpload(admin, { orgId: 'o', visitId: 'v', filename: 'a.jpg' })]) {
      if ('error' in r) throw new Error(r.error)
      expect(r.preview).toEqual({ storagePath: photoPreviewPath(r.storagePath), signedUploadToken: `tok:${photoPreviewPath(r.storagePath)}` })
    }
  })
  it('no preview token is not an error', async () => {
    const r = await registerJobPhotoUpload(fakeAdmin({}, { signFails: true }).admin, { orgId: 'o', jobId: 'j', filename: 'a.jpg' })
    expect(r).not.toHaveProperty('error')
    expect(r).not.toHaveProperty('preview')
  })
  it('the photo saves with no preview at all', async () => {
    const none = fakeAdmin({ [MAIN]: main })
    expect(await finalizeJobPhotoUpload(none.admin, args)).toHaveProperty('photo')
    expect(none.removed).toEqual([])
  })
  it('a refused or unsaved photo takes its preview with it', async () => {
    const refused = fakeAdmin({ [MAIN]: { ...main, head: HTML }, [PREVIEW]: { size: 400, mimetype: 'image/jpeg' } })
    expect(await finalizeJobPhotoUpload(refused.admin, args)).toHaveProperty('error')
    expect(refused.removed).toEqual([MAIN, PREVIEW])
    const unsaved = fakeAdmin({ [MAIN]: main, [PREVIEW]: { size: 400, mimetype: 'image/jpeg' } }, { insertError: true })
    expect(await finalizeJobPhotoUpload(unsaved.admin, args)).toHaveProperty('error')
    expect(unsaved.removed).toEqual([MAIN, PREVIEW])
  })
})

describe('signing a list', () => {
  it('one call for the whole list; a photo without a preview is left out', async () => {
    const paths = Array.from({ length: 60 }, (_, i) => `o/jobs/j/photos/${i}.jpg`)
    const { admin, signCalls } = fakeAdmin({ [photoPreviewPath(paths[0]) as string]: { size: 1, mimetype: 'image/jpeg' } })
    const map = await signPhotoPreviews(admin, 'o', paths)
    expect(signCalls).toHaveLength(1)
    expect(Array.from(map)).toEqual([[paths[0], `signed:${photoPreviewPath(paths[0])}`]])
  })
  it("never signs outside the company, even when the row says so", async () => {
    const theirs = 'other/jobs/j/photos/a.jpg'
    const { admin, signCalls } = fakeAdmin({ [photoPreviewPath(theirs) as string]: { size: 1, mimetype: 'image/jpeg' } })
    expect((await signPhotoPreviews(admin, 'o', [theirs, 'o/../other/jobs/j/photos/a.jpg', null])).size).toBe(0)
    expect(signCalls).toHaveLength(0)
  })
  it('a signing failure is an empty answer, not an error', async () => {
    const admin = { storage: { from: () => ({ createSignedUrls: async () => { throw new Error('down') } }) } } as never
    jest.spyOn(console, 'error').mockImplementation(() => {})
    expect((await signPhotoPreviews(admin, 'o', ['o/jobs/j/photos/a.jpg'])).size).toBe(0)
  })
})

describe('public upload limits', () => {
  it('a preview with no photo, too big or not a JPEG is counted; a small JPEG beside its photo is not', async () => {
    const at = (name: string) => `o/jobs/j/photo-previews/${name}.jpg`
    const ok = { size: 40_000, mimetype: 'image/jpeg' }
    const { admin } = fakeAdmin({ [at('good.jpg')]: ok, [at('nophoto.jpg')]: ok, [at('big.jpg')]: { ...ok, size: PREVIEW_MAX_BYTES + 1 }, [at('html.jpg')]: { ...ok, mimetype: 'text/html' } })
    expect(await countOrphanPreviews(admin, 'o/jobs/j/photos', ['good.jpg', 'big.jpg', 'html.jpg'])).toBe(3)
  })
  it('a listing error is "could not check", not zero', async () => {
    const admin = { storage: { from: () => ({ list: async () => ({ data: null, error: { message: 'x' } }) }) } } as never
    expect(await countOrphanPreviews(admin, 'o/jobs/j/photos', [])).toBeNull()
  })
})
