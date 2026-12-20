/** Today → My day: crew-lead-only people land on their crew's day; owners and the office stay on Today (with a link). */
import fs from 'node:fs'
import path from 'node:path'

import { opensMyDay } from '@/lib/today'

describe('opensMyDay', () => {
  it('a crew lead with no job board (field tech lead) is sent to My day', () => {
    expect(opensMyDay({ ledCrews: 1, canJobBoard: false, kind: 'crew' })).toBe(true)
    expect(opensMyDay({ ledCrews: 2, canJobBoard: false, kind: 'crew' })).toBe(true)
  })
  it('sales reps, closers and managers who lead a crew keep Today (with a link)', () => {
    expect(opensMyDay({ ledCrews: 1, canJobBoard: false, kind: 'closer' })).toBe(false)
  })
  it('owners and office people who also lead a crew stay on Today', () => {
    expect(opensMyDay({ ledCrews: 1, canJobBoard: true, kind: 'owner' })).toBe(false)
    expect(opensMyDay({ ledCrews: 1, canJobBoard: true, kind: 'ops' })).toBe(false)
  })
  it('no led crew (a plain crew member, or a failed read) and setters stay on Today', () => {
    expect(opensMyDay({ ledCrews: 0, canJobBoard: false, kind: 'crew' })).toBe(false)
    expect(opensMyDay({ ledCrews: 1, canJobBoard: false, kind: 'setter' })).toBe(false)
  })
})

describe('Today page wiring', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'app/today/page.tsx'), 'utf8')
  it('the canvass phone redirect runs first, then My day; crew days only where service plans are on', () => {
    const canvass = src.indexOf("redirect('/canvass')")
    const myDay = src.indexOf("redirect('/my-day')")
    expect(canvass).toBeGreaterThan(0)
    expect(myDay).toBeGreaterThan(canvass)
    expect(src).toMatch(/orgProfile\.features\.servicePlans \? await loadCrewSubIds\(/)
    expect(src).toContain('<Link href="/my-day">My day</Link>')
  })
  it('My day is a signed-in page, never under the public /crew/ paths', () => {
    const { isPublicPath } = jest.requireActual('@/lib/public-paths') as typeof import('@/lib/public-paths')
    expect(isPublicPath('/my-day')).toBe(false)
    expect(isPublicPath('/manifest.webmanifest')).toBe(true)
  })
})
