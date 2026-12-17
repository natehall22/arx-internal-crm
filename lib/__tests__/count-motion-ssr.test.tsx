/** @jest-environment node */
import { renderToStaticMarkup } from 'react-dom/server'

import { CountTo, countPre } from '@/components/ui/count-to'
import { FillBar } from '@/components/ui/fill-bar'

describe('server HTML: the real value is always in the page (never a false 0)', () => {
  it('a count carries its real text, held invisible until the page runs (no real-then-0 flash)', () => {
    const html = renderToStaticMarkup(<CountTo value={70} />)
    expect(html).toContain('>70<')
    expect(html).toContain('count-pre')
    expect(html).not.toContain('aria-hidden')
  })
  it('a percent keeps its real text', () => {
    expect(renderToStaticMarkup(<CountTo value={12} format="percent" />)).toContain('>12%<')
  })
  it('money carries its real text in the HTML and is held until mounted, like any count', () => {
    const html = renderToStaticMarkup(<CountTo value={5000} format="money" />)
    expect(html).toContain('>$5,000<')
    expect(html).toContain('count-pre')
  })
  it('a number that could not load is a dash', () => {
    expect(renderToStaticMarkup(<CountTo value={null} />)).toBe('—')
  })
  it('a bar is drawn at its real share in the HTML, held until mounted', () => {
    expect(renderToStaticMarkup(<FillBar share={0.4} />)).toContain('width:40%')
    expect(renderToStaticMarkup(<FillBar share={0.4} />)).toContain('count-pre')
    expect(countPre(true)).toBeUndefined()
  })
})
