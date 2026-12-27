/** The sales page's sample data (components/landing/front): the sums add up, the dates are real, and each trade tells one story. */
import fs from 'fs'
import path from 'path'
import { balance, costLines, money, paidToDate, pastDue, TRADES } from '@/components/landing/front/copy'

const dir = path.join(process.cwd(), 'components/landing/front')
const source = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8')
it('has the five trades, and the switch knows each one', () => {
  expect(TRADES.map((t) => t.id)).toEqual(['lawn', 'cleaning', 'service', 'builder', 'roofing'])
  const css = source('front.module.css')
  for (const { id } of TRADES) expect(css).toContain(`[data-trade='${id}']`)
})

it('names only real days: every weekday matches its date in 2027', () => {
  const text = ['copy.ts', 'Record.tsx', 'FrontPage.tsx'].map(source).join('\n')
  const said = Array.from(text.matchAll(/\b(Sun|Mon|Tue|Wed|Thu|Fri|Sat)(?:sday|day|nesday|rsday|urday)?,? (?:(Jan|Feb|Mar) )?(\d{1,2})\b/g))
  expect(said.length).toBeGreaterThan(8)
  for (const [words, day, month, date] of said) {
    const real = new Date(Date.UTC(2027, ['Jan', 'Feb', 'Mar'].indexOf(month ?? 'Mar'), Number(date))).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' })
    expect(`${words}: ${day}`).toBe(`${words}: ${real}`)
  }
})

describe.each(TRADES.map((t) => [t.id, t] as const))('%s', (_id, t) => {
  it('adds up', () => {
    expect(t.deposit).toBeGreaterThan(0)
    expect(paidToDate(t)).toBeGreaterThanOrEqual(t.deposit)
    expect(balance(t)).toBe(t.price - paidToDate(t))
    expect(balance(t)).toBeGreaterThan(0)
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
    expect(cards[0][2]).toBe(t.booking ?? t.work)
    expect(t.asked).toBeTruthy()
    expect(t.stops).toHaveLength(4)
  })

  it('books each column without overlaps, and a new roof takes the day', () => {
    const start = (time: string) => {
      const [, h, m, half] = /^(\d+)(?::(\d+))?(?:–\d+)?(?: (AM|PM))?/.exec(time)!
      return (Number(h) % 12) + Number(m ?? 0) / 60 + (half === 'PM' ? 12 : 0)
    }
    for (const [, cards] of t.board) {
      for (const [time, , what, hours] of cards) {
        const window = /^(\d+)–(\d+)/.exec(time)
        if (window) expect(hours).toBe((Number(window[2]) - Number(window[1]) + 12) % 12)
        if (what === 'New roof') expect(hours).toBe(8)
      }
      cards.slice(1).forEach(([time], i) => expect(start(time)).toBeGreaterThanOrEqual(start(cards[i][0]) + cards[i][3]))
    }
  })

  it('says the same past-due amounts in the answer and in the record', () => {
    expect(t.due).toHaveLength(2)
    for (const [who, what] of t.due) expect(pastDue(t)).toContain(`${who} ${what}`)
  })

  it('has its whole picture set, and four stops on it', () => {
    const hero = path.join(process.cwd(), 'public/brand/hero')
    for (const layer of ['full', 'no-ribbon', 'ribbon']) {
      for (const size of ['1920x1500', '900x700']) {
        expect(fs.existsSync(path.join(hero, `${t.id}-${layer}-${size}.webp`))).toBe(true)
      }
    }
    const positions = JSON.parse(fs.readFileSync(path.join(hero, `${t.id}-positions.json`), 'utf8'))
    expect(positions.desktop.stops).toHaveLength(4)
    expect(positions.phone.stops).toHaveLength(4)
  })
})
