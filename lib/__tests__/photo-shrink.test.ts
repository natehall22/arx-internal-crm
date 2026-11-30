import { shrinkFileForUpload, shrinkImage, shrunkFileName } from '@/lib/photo-shrink'

type Drawn = { w: number; h: number; type: string | undefined; filled: boolean }

function setup(opts: { width: number; height: number; outBytes?: number; decodeFails?: boolean }) {
  const drawn: Drawn[] = []
  const g = globalThis as unknown as Record<string, unknown>
  g.createImageBitmap = jest.fn(async () => {
    if (opts.decodeFails) throw new Error('cannot decode')
    return { width: opts.width, height: opts.height, close() {} }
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
        cb(new Blob([new Uint8Array(opts.outBytes ?? 400_000)], { type }))
      },
    }
    return canvas as unknown as HTMLCanvasElement
  }) as typeof document.createElement)
  return drawn
}

const big = (name: string, type: string, bytes = 5_000_000) => new File([new Uint8Array(bytes)], name, { type })

afterEach(() => {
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

  it('GIF and SVG are left alone', async () => {
    setup({ width: 4000, height: 3000 })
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
    const out = await shrinkFileForUpload(big('IMG 3.PNG'.replace('PNG', 'webp'), 'image/webp'))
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
