import { readFileSync } from 'fs'
import path from 'path'

const { countLine, INCLUDE, EXCLUDE } = require('../../scripts/ui-ratchet-rules.cjs')

describe('ui ratchet rules', () => {
  it('counts each off-kit style', () => {
    expect(countLine('<div className="rounded-lg shadow-md">')).toEqual({ radius: 1, shadow: 1 })
    expect(countLine('<div className="rounded border">')).toEqual({ radius: 1 })
    expect(countLine('<h1 className="text-2xl">')).toEqual({ h1: 1 })
    expect(countLine('<Link>← Back</Link>')).toEqual({ back: 1 })
    expect(countLine('<button className="bg-indigo-600 text-white px-3">')).toEqual({ solid: 1 })
    expect(countLine('<span className="rounded-full bg-green-100 px-2">')).toEqual({ pill: 1 })
    expect(countLine('<div className="rounded-lg border bg-white p-4">')).toEqual({ radius: 1, card: 1 })
  })
  it('leaves the kit styles alone', () => {
    expect(countLine('<div className="rounded-ui border border-surface-line shadow-sm">')).toEqual({})
    expect(countLine('<div className="rounded-full shadow-lg rounded-none rounded-t-ui">')).toEqual({})
    expect(countLine('<button className="hover:bg-indigo-600 text-white">')).toEqual({})
    expect(countLine('<div className="drop-shadow-lg">')).toEqual({})
  })
  it('counts only class strings: directional and arbitrary forms count, prose and comments do not', () => {
    expect(countLine('<div className="rounded-t-lg p-2">')).toEqual({ radius: 1 })
    expect(countLine('<div className="rounded-[10px] p-2">')).toEqual({ radius: 1 })
    expect(countLine('<div className="shadow-[0_1px_2px_#000] p-2">')).toEqual({ shadow: 1 })
    expect(countLine('<div className="p-2 sm:rounded-lg">')).toEqual({ radius: 1 })
    expect(countLine("<p>Rounded up to the next bale; the price is rounded.</p>")).toEqual({})
    expect(countLine("const note = 'rounded up to a whole bale'")).toEqual({})
    expect(countLine('// the card is rounded and has a shadow')).toEqual({})
    expect(countLine('<div className="rounded-ui rounded-t-ui rounded-b-none p-2">')).toEqual({})
  })
  it('back counts a "← Name" link, not a pager or keyboard hint or a comment', () => {
    expect(countLine('<Link href="/x">← Customers</Link>')).toEqual({ back: 1 })
    expect(countLine('<span>← → to move</span>')).toEqual({})
    expect(countLine('<kbd>←</kbd>')).toEqual({})
    expect(countLine('<button onClick={prev}>← Week before</button>')).toEqual({})
    expect(countLine('{/* ← Back arrow comment */}')).toEqual({})
  })
  it('honours ui-ok and skips the kit, PDFs and customer pages', () => {
    expect(countLine('<h1 className="x"> {/* ui-ok: the file header */}')).toEqual({})
    for (const f of ['components/ui/card.tsx', 'components/QuoteApprovalPDF.tsx', 'app/crew/day/[token]/page.tsx', 'app/(canvass-app)/canvass/x.tsx', 'app/sisu/IncentivesClient.tsx']) {
      expect(INCLUDE.test(f) && !EXCLUDE.test(f)).toBe(false)
    }
    expect(INCLUDE.test('app/today/page.tsx') && !EXCLUDE.test('app/today/page.tsx')).toBe(true)
  })
})

describe('Button size', () => {
  it('sm is 44px at every width (no desktop shrink)', () => {
    const src = readFileSync(path.join(__dirname, '../../components/ui/button.tsx'), 'utf8')
    expect(src).not.toMatch(/2\.25rem/)
    expect(src).toMatch(/sm: 'min-h-tap/)
  })
})
