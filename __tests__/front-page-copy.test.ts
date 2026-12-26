/** The sales page's sample data (components/landing/front): the sums add up, the dates are real, and each trade tells one story. */
import fs from 'fs'
import path from 'path'
import { balance, costLines, money, TRADES, type Trade } from '@/components/landing/front/copy'

const dir = path.join(process.cwd(), 'components/landing/front')
const source = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8')
const tileOf = (t: Trade, title: string) => t.tiles.find((x) => x.title === title)
const dollars = (s: string) => Number(s.replace(/[$,]/g, ''))

it('has the five trades, and the switch knows each one', () => {
  expect(TRADES.map((t) => t.id)).toEqual(['lawn', 'cleaning', 'service', 'builder', 'roofing'])
  const css = source('front.module.css')
  for (const { id } of TRADES) expect(css).toContain(`[data-trade='${id}']`)
})

it('names only real days: every weekday matches its date in 2027', () => {
  const text = ['copy.ts', 'pieces.tsx', 'FrontPage.tsx', 'Drawing.tsx'].map(source).join('\n')
  const said = Array.from(text.matchAll(/\b(Sun|Mon|Tue|Wed|Thu|Fri|Sat)(?:sday|day|nesday|rsday|urday)?,? (?:Mar )?(\d{1,2})\b/g))
  expect(said.length).toBeGreaterThan(8)
  for (const [words, day, date] of said) {
    const real = new Date(Date.UTC(2027, 2, Number(date))).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' })
    expect(`${words}: ${day}`).toBe(`${words}: ${real}`)
  }
})

describe.each(TRADES.map((t) => [t.id, t] as const))('%s', (_id, t) => {
  it('adds up', () => {
    expect(t.deposit).toBeGreaterThan(0)
    expect(balance(t)).toBe(t.price - t.deposit)
    const lines = costLines(t)
    const left = t.price - t.costs.reduce((n, [, c]) => n + c, 0)
    expect(left).toBeGreaterThan(0)
    expect(lines[0]).toEqual(['Sold', money(t.price)])
    expect(lines[lines.length - 1]).toEqual(['Left before overhead', money(left)])
  })

  it('tells one story about its sample job', () => {
    const [column, cards] = t.board[0]
    expect(column).toBeTruthy()
    expect(cards[0][1]).toContain(t.customer)
    expect(cards[0][2]).toBe(t.work)
    expect(t.office[0][0]).toBe(t.customer)
    expect(t.office[0][2]).toBe('Schedule')
    expect(t.tiles).toHaveLength(12)
    expect(new Set(t.tiles.map((x) => x.title)).size).toBe(12)
    expect(tileOf(t, t.customer)?.lines).toEqual(
      expect.arrayContaining([[t.work, money(t.price)], [t.signed, 'Mar 8', 'good'], ['Date', 'Not booked', 'wait']]),
    )
  })

  it('says the same past-due amounts in the answer and on the wall', () => {
    const due = tileOf(t, 'Money due')!.lines
    expect(t.pastDue).toBe(due.slice(0, 2).map(([who, what]) => `${who} ${what}`).join(' and '))
  })
})

it('bills the builder’s lots as one payment that is their sum', () => {
  const lines = tileOf(TRADES[3], 'Master invoice')!.lines
  const lots = lines.filter(([k]) => k.startsWith('Lot ')).reduce((n, [, v]) => n + dollars(v), 0)
  expect(lines.find(([k]) => k === 'One payment')![1]).toBe(money(lots))
})

it('measures one roof: the tile, the drawing and the proposal agree', () => {
  const roof = TRADES[4]
  const drawing = source('Drawing.tsx')
  const measure = Object.fromEntries(tileOf(roof, 'Roof measure')!.lines.map(([k, v]) => [k, v]))
  expect(drawing).toContain(`${measure.Squares} squares`)
  expect(drawing).toContain(`Ridge ${measure.Ridge}`)
  expect(drawing).toContain(`Hips ${measure.Hips}`)
  expect(roof.card.lines).toContainEqual(['Proposal', money(roof.price)])
})
