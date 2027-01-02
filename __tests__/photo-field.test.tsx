import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import { PhotoField } from '@/components/ui/photo-field'

const mockShrink = jest.fn()
const mockHeic = jest.fn()
jest.mock('heic2any', () => ({ __esModule: true, default: (o: unknown) => mockHeic(o) }))
jest.mock('@/lib/photo-shrink', () => ({ shrinkFileForUpload: (f: File) => mockShrink(f) }))
jest.mock('@/components/ui/confirm-dialog', () => ({ confirmDialog: async () => true }))

const input = (c: HTMLElement) => c.querySelector('input[type=file]') as HTMLInputElement
const pick = (c: HTMLElement, f: File) => fireEvent.change(input(c), { target: { files: [f] } })

beforeEach(() => {
  jest.resetAllMocks()
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ image_url: 'https://x/new.jpg', updated_at: 'v2' }) })) as never
})

describe('PhotoField', () => {
  it('checks the type AFTER shrinking: a HEIC phone photo that converts to JPEG is uploaded, with the held version', async () => {
    mockShrink.mockImplementation(async (f: File) => new File([f], 'p.jpg', { type: 'image/jpeg' }))
    const onChange = jest.fn()
    const { container } = render(<PhotoField endpoint="/api/x/image" name="Gold" imageUrl={null} canEdit expectedUpdatedAt="v1" onChange={onChange} />)
    pick(container, new File(['x'], 'p.heic', { type: 'image/heic' }))
    await waitFor(() => expect(global.fetch).toHaveBeenCalled())
    const body = (global.fetch as jest.Mock).mock.calls[0][1].body as FormData
    expect((body.get('file') as File).type).toBe('image/jpeg')
    expect(body.get('expectedUpdatedAt')).toBe('v1')
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ image_url: 'https://x/new.jpg', updated_at: 'v2' }))
  })
  it('a file that is still not a supported picture after shrinking is refused with a message and never sent', async () => {
    mockShrink.mockImplementation(async (f: File) => f)
    const { container } = render(<PhotoField endpoint="/api/x/image" name="Gold" imageUrl={null} canEdit />)
    pick(container, new File(['x'], 'p.heic', { type: 'image/heic' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Use a JPEG, PNG, WebP or GIF picture')
    expect(global.fetch).not.toHaveBeenCalled()
  })
  it('a 409 shows the server message as an alert and does not report a change', async () => {
    mockShrink.mockImplementation(async (f: File) => f)
    global.fetch = jest.fn(async () => ({ ok: false, json: async () => ({ error: 'Someone just changed this — refresh and try again' }) })) as never
    const onChange = jest.fn()
    const { container } = render(<PhotoField endpoint="/api/x/image" name="Gold" imageUrl={null} canEdit onChange={onChange} />)
    pick(container, new File(['x'], 'p.jpg', { type: 'image/jpeg' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Someone just changed this')
    expect(onChange).not.toHaveBeenCalled()
  })
  it('thumb layout: tap-size buttons, and a drop of several files keeps the first with a neutral note (not an alert)', async () => {
    mockShrink.mockImplementation(async (f: File) => f)
    const { container } = render(<PhotoField layout="thumb" endpoint="/api/x/image" name="Gold" imageUrl="https://x/a.jpg" canEdit />)
    expect(screen.getByRole('button', { name: 'Change' }).className).toContain('min-h-tap')
    expect(screen.getByRole('button', { name: 'Remove' }).className).toContain('min-h-tap')
    const drop = container.querySelector('button[title]') as HTMLElement
    fireEvent.drop(drop, { dataTransfer: { files: [new File(['a'], 'a.jpg', { type: 'image/jpeg' }), new File(['b'], 'b.jpg', { type: 'image/jpeg' })] } })
    await waitFor(() => expect(screen.getByText('Only one photo is kept, so the first one was used')).toBeInTheDocument())
    expect(screen.getByText('Only one photo is kept, so the first one was used').getAttribute('role')).toBe('status')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  describe('iPhone HEIC (heic), a person’s round picture (picture)', () => {
    const heic = () => new File(['x'], 'IMG_1.HEIC', { type: '' })
    const round = (url: string | null) => <span data-testid="face">{url ?? 'initials'}</span>
    beforeEach(() => mockShrink.mockImplementation(async (f: File) => f)) // a browser that cannot open HEIC hands it back
    it('converts it before sending; the picture and buttons follow the answer (photo_url)', async () => {
      mockHeic.mockResolvedValue(new Blob(['j'], { type: 'image/jpeg' }))
      global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ photo_url: '/api/sisu/people/u/photo?v=2' }) })) as never
      const { container } = render(<PhotoField layout="thumb" heic endpoint="/api/x" name="Rex" imageUrl={null} canEdit picture={round} />)
      expect(container.querySelector('input')?.accept).toContain('image/heic')
      pick(container, heic())
      await waitFor(() => expect(screen.getByTestId('face').textContent).toBe('/api/sisu/people/u/photo?v=2'))
      const sent = ((global.fetch as jest.Mock).mock.calls[0][1].body as FormData).get('file') as File
      expect([sent.type, sent.name]).toEqual(['image/jpeg', 'IMG_1.jpg'])
      expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument()
    })
    it('one that cannot be opened says so and sends nothing', async () => {
      mockHeic.mockRejectedValue(new Error('ERR_LIBHEIF'))
      const { container } = render(<PhotoField layout="thumb" heic endpoint="/api/x" name="Rex" imageUrl={null} canEdit picture={round} />)
      pick(container, heic())
      expect((await screen.findByRole('alert')).textContent).toMatch(/could not be opened here/)
      expect(global.fetch).not.toHaveBeenCalled()
    })
  })
})
