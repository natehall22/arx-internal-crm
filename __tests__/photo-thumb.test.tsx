import { fireEvent, render } from '@testing-library/react'

import PhotoThumb from '@/components/PhotoThumb'

const img = (c: HTMLElement) => c.querySelector('img') as HTMLImageElement
const src = (c: HTMLElement) => img(c).getAttribute('src')

describe('PhotoThumb', () => {
  it('no preview: the full picture, lazily', () => {
    const { container } = render(<PhotoThumb preview={null} full="/full" alt="" />)
    expect(src(container)).toBe('/full')
    expect(img(container).getAttribute('loading')).toBe('lazy')
  })
  it('picks up a preview that lands after the photo was first listed', () => {
    const { container, rerender } = render(<PhotoThumb preview={null} full="/full" alt="" />)
    rerender(<PhotoThumb preview="/p1" full="/full" alt="" />)
    expect(src(container)).toBe('/p1')
  })
  it('keeps the first preview link on reload, tries the new one when it expires, then the full picture', () => {
    const { container, rerender } = render(<PhotoThumb preview="/p1" full="/full" alt="" />)
    rerender(<PhotoThumb preview="/p2" full="/full" alt="" />)
    expect(src(container)).toBe('/p1')
    fireEvent.error(img(container))
    expect(src(container)).toBe('/p2')
    fireEvent.error(img(container))
    expect(src(container)).toBe('/full')
  })
})
