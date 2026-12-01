import { documentImageMayShrink, extractExifApp1, resetExifOrientation, shrinkFileForUpload, shrinkImage, shrunkFileName, spliceExif } from '@/lib/photo-shrink'

type Drawn = { w: number; h: number; type: string | undefined; filled: boolean }

const closed = { count: 0 }

function setup(opts: { width: number; height: number; outBytes?: number; decodeFails?: boolean }) {
  const drawn: Drawn[] = []
  const g = globalThis as unknown as Record<string, unknown>
  g.createImageBitmap = jest.fn(async () => {
    if (opts.decodeFails) throw new Error('cannot decode')
    return { width: opts.width, height: opts.height, close: () => { closed.count++ } }
  })
  const realCreate = document.createElement.bind(document)
  jest.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
    if (tag !== 'canvas') return realCreate(tag)
    const state: Drawn = { w: 0, h: 0, type: undefined, filled: false }
    const canvas = {
      set width(v: number) { state.w = v },
      get width() { return state.w },
      set height(v: number) { state.h = v },
      get height() { return state.h },
      getContext: () => ({ fillStyle: '', fillRect: () => { state.filled = true }, drawImage: () => {} }),
      toBlob: (cb: (b: Blob | null) => void, type?: string) => {
        state.type = type
        drawn.push(state)
        const out = new Uint8Array(opts.outBytes ?? 400_000)
        out.set([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02, 0x01]) // a JPEG start (SOI + SOS)
        cb(new Blob([out], { type }))
      },
    }
    return canvas as unknown as HTMLCanvasElement
  }) as typeof document.createElement)
  return drawn
}

const big = (name: string, type: string, bytes = 5_000_000) => new File([new Uint8Array(bytes)], name, { type })

afterEach(() => {
  closed.count = 0
  jest.restoreAllMocks()
  delete (globalThis as unknown as Record<string, unknown>).createImageBitmap
})

describe('shrinkImage routing', () => {
  it('a big phone JPEG is scaled to the 2400 long edge and re-encoded as JPEG', async () => {
    const drawn = setup({ width: 4032, height: 3024 })
    const out = await shrinkImage(big('IMG_1.jpg', 'image/jpeg'))
    expect(out.type).toBe('image/jpeg')
    expect(out.size).toBe(400_000)
    expect(drawn[0]).toMatchObject({ w: 2400, h: 1800, type: 'image/jpeg', filled: true })
  })

  it('PDFs and other non-images come back as the very same object, never decoded', async () => {
    const drawn = setup({ width: 4000, height: 3000 })
    const pdf = big('scope.pdf', 'application/pdf', 6_000_000)
    expect(await shrinkImage(pdf)).toBe(pdf)
    expect(await shrinkFileForUpload(pdf)).toBe(pdf)
    const doc = big('a.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    expect(await shrinkFileForUpload(doc)).toBe(doc)
    expect((globalThis as unknown as { createImageBitmap: jest.Mock }).createImageBitmap).not.toHaveBeenCalled()
    expect(drawn).toHaveLength(0)
  })

  it('GIF, SVG and WebP are left alone', async () => {
    setup({ width: 4000, height: 3000 })
    const webp = big('a.webp', 'image/webp')
    expect(await shrinkImage(webp)).toBe(webp)
    const gif = big('a.gif', 'image/gif')
    const svg = big('a.svg', 'image/svg+xml')
    expect(await shrinkImage(gif)).toBe(gif)
    expect(await shrinkImage(svg)).toBe(svg)
  })

  it('a small picture inside the edge cap is not touched', async () => {
    const drawn = setup({ width: 1600, height: 1200 })
    const f = big('small.jpg', 'image/jpeg', 900_000)
    expect(await shrinkImage(f)).toBe(f)
    expect(drawn).toHaveLength(0)
  })

  it('an undecodable file (HEIC on most browsers) is sent as the original', async () => {
    setup({ width: 0, height: 0, decodeFails: true })
    const heic = big('IMG_2.heic', 'image/heic')
    expect(await shrinkImage(heic)).toBe(heic)
    expect(await shrinkFileForUpload(heic)).toBe(heic)
  })

  it('no createImageBitmap (old browser) sends the original', async () => {
    const f = big('a.jpg', 'image/jpeg')
    expect(await shrinkImage(f)).toBe(f)
  })

  it('a big PNG stays PNG (keeps transparency) and is not given a white background', async () => {
    const drawn = setup({ width: 3000, height: 2000 })
    const out = await shrinkImage(big('shot.png', 'image/png'))
    expect(out.type).toBe('image/png')
    expect(drawn[0]).toMatchObject({ type: 'image/png', filled: false })
  })

  it('if the result is not smaller than the original, the original is sent', async () => {
    setup({ width: 3000, height: 2000, outBytes: 6_000_000 })
    const f = big('a.jpg', 'image/jpeg', 5_000_000)
    expect(await shrinkImage(f)).toBe(f)
  })
})

describe('shrinkFileForUpload keeps name, type and size consistent', () => {
  it('a converted photo is a .jpg File of type image/jpeg with the shrunk size', async () => {
    setup({ width: 4032, height: 3024 })
    const out = await shrinkFileForUpload(big('IMG 3.heic', 'image/heic'))
    expect(out.name).toBe('IMG_3.jpg')
    expect(out.type).toBe('image/jpeg')
    expect(out.size).toBe(400_000)
  })

  it('a shrunk PNG keeps a .png name', async () => {
    setup({ width: 3000, height: 2000 })
    const out = await shrinkFileForUpload(big('screenshot.png', 'image/png'))
    expect(out.name).toBe('screenshot.png')
    expect(out.type).toBe('image/png')
  })

  it('name helper', () => {
    expect(shrunkFileName('a b.HEIC', 'image/jpeg')).toBe('a_b.jpg')
    expect(shrunkFileName('', 'image/jpeg')).toBe('photo.jpg')
  })
})

describe('bitmap is always closed', () => {
  it('after a shrink, after a keep, and when drawing throws', async () => {
    setup({ width: 4032, height: 3024 })
    await shrinkImage(big('a.jpg', 'image/jpeg'))
    expect(closed.count).toBe(1)
    setup({ width: 800, height: 600 })
    await shrinkImage(big('b.jpg', 'image/jpeg', 100_000))
    expect(closed.count).toBe(2)
    setup({ width: 4032, height: 3024 })
    jest.spyOn(document, 'createElement').mockImplementation(() => { throw new Error('canvas gone') })
    const f = big('c.jpg', 'image/jpeg')
    expect(await shrinkImage(f)).toBe(f)
    expect(closed.count).toBe(3)
  })
})

describe('document paperwork keeps full size', () => {
  it('only plain misc documents shrink', () => {
    expect(documentImageMayShrink('misc')).toBe(true)
    expect(documentImageMayShrink(undefined)).toBe(true)
    expect(documentImageMayShrink('permit')).toBe(false)
    expect(documentImageMayShrink('contract')).toBe(false)
    expect(documentImageMayShrink('misc', 'signed_executed')).toBe(false)
  })
})

/** A JPEG: SOI, APP0 (JFIF), APP1 Exif (little endian, IFD0 = Orientation 6 + DateTimeOriginal-ish pointer entry), SOS. */
function fixtureJpeg(): Uint8Array {
  const tiff = [
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, // II, 42, IFD0 at 8
    0x02, 0x00, // 2 entries
    0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00, // Orientation = 6
    0x25, 0x88, 0x04, 0x00, 0x01, 0x00, 0x00, 0x00, 0x1a, 0x00, 0x00, 0x00, // GPS IFD pointer
    0x00, 0x00, 0x00, 0x00,
  ]
  const payload = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...tiff]
  const len = payload.length + 2
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, 0xff, 0xe1, len >> 8, len & 255, ...payload, 0xff, 0xda, 0x00, 0x02, 0x01])
}

describe('EXIF is kept', () => {
  it('finds the Exif segment and resets orientation to 1 without touching the rest', () => {
    const seg = extractExifApp1(fixtureJpeg())!
    expect(seg).not.toBeNull()
    const reset = resetExifOrientation(seg)
    expect(seg[10 + 8 + 2 + 8]).toBe(6) // original untouched
    expect(reset[10 + 8 + 2 + 8]).toBe(1)
    expect(Array.from(reset.slice(0, 10))).toEqual(Array.from(seg.slice(0, 10)))
    // the GPS pointer entry is unchanged
    expect(Array.from(reset.slice(10 + 8 + 2 + 12))).toEqual(Array.from(seg.slice(10 + 8 + 2 + 12)))
  })

  it('splices the segment right after SOI of the new JPEG', () => {
    const seg = resetExifOrientation(extractExifApp1(fixtureJpeg())!)
    const fresh = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, 0xff, 0xda, 0x00, 0x02, 0x01])
    const out = spliceExif(fresh, seg)
    expect(Array.from(out.slice(0, 2))).toEqual([0xff, 0xd8])
    expect(extractExifApp1(out)).not.toBeNull()
    expect(Array.from(out.slice(2 + seg.length))).toEqual(Array.from(fresh.slice(2)))
  })

  it('a JPEG with no Exif gives null', () => {
    expect(extractExifApp1(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02, 0x01]))).toBeNull()
  })

  it('shrinkImage output carries the original EXIF with orientation 1', async () => {
    setup({ width: 4032, height: 3024 })
    const orig = fixtureJpeg()
    const padded = new Uint8Array(5_000_000)
    padded.set(orig)
    const file = new File([padded], 'IMG.jpg', { type: 'image/jpeg' })
    const out = await shrinkImage(file)
    expect(out).not.toBe(file)
    const bytes = await new Promise<Uint8Array>((res) => {
      const r = new FileReader()
      r.onload = () => res(new Uint8Array(r.result as ArrayBuffer))
      r.readAsArrayBuffer(out)
    })
    const seg = extractExifApp1(bytes)
    expect(seg).not.toBeNull()
    expect(seg![10 + 8 + 2 + 8]).toBe(1)
  })
})
