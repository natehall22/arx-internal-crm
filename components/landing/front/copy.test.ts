/** The sales page's promises about its own sample data, kept beside it: three rows on the opening card, quotes that add up, no claims we do not make. */
import fs from 'fs'
import path from 'path'
import { TRADES } from './copy'
import { SCREENS } from './pictures'

const dir = path.join(process.cwd(), 'components/landing/front')

describe.each(TRADES.map((t) => [t.id, t] as const))('%s', (id, t) => {
  it('shows three rows of the day, an urgent call counting as one', () => {
    expect(t.route.rows.length + (t.route.urgent ? 1 : 0)).toBe(3)
  })

  it('quotes lines that add up to the price', () => {
    expect(t.scope.lines.reduce((n, [, , price]) => n + price, 0)).toBe(t.price)
  })

  it('has every screen', () => {
    for (const shot of Object.values(SCREENS)) expect(shot[id]).toBeTruthy()
  })
})

it('does not claim texting, an Android app, construction tools or QuickBooks', () => {
  const words = fs.readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && !f.includes('.test.')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n')
  expect(words).not.toMatch(/quickbooks|android|\btexting\b|text message|\bSMS\b|selections|daily logs?/i)
})
