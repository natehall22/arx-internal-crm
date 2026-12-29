/** The sales page's promises about its own sample data, kept beside it: three rows on the opening card, quotes that add up, no claims we do not make. */
import fs from 'fs'
import path from 'path'
import { DOORS, PLANS, TRADES } from './copy'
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

describe('the door-to-door section', () => {
  const words = [DOORS.title, DOORS.say, DOORS.also, DOORS.price, DOORS.picture, DOORS.phone, ...DOORS.steps.flatMap((x) => [x.title, x.say])].join(' ')
  const drawn = fs.readFileSync(path.join(dir, 'Doors.tsx'), 'utf8')

  it('takes its price from the pricing rows', () => {
    const addOn = PLANS.find((p) => p.name === 'Door-to-door')!
    expect(DOORS.price).toContain(`${addOn.price} a month`)
    expect(drawn).not.toContain('299')
  })

  it('never ties the page to one trade, or names what is a separate option', () => {
    expect(words).not.toMatch(/inspect|roof(?!\b)|insurance|storm|hail|solar|soft wash|\btick\b|ARX|texting|android/i)
    // on screen too: every word between the drawing's tags
    expect((drawn.match(/>[^<>{}()=]+</g) ?? []).join(' ')).not.toMatch(/inspect/i)
  })

  it('has three steps as radio buttons, the finished one first', () => {
    expect(DOORS.steps.map((x) => x.title)).toEqual(['Assign territory', 'Log a knock', 'Book appointment'])
    expect(drawn).toContain('type="radio"')
    expect(drawn).toContain('defaultChecked={i === DOORS.steps.length - 1}')
  })

  it('promises only new doors with no signal', () => {
    expect(DOORS.steps[1].say).toContain('New doors save even with no signal')
  })

  it('draws the work area as the real map does', () => {
    const css = fs.readFileSync(path.join(dir, 'front.module.css'), 'utf8')
    expect(css).toMatch(/\.doorArea \{ fill: #6366f1; fill-opacity: \.13;[^}]*stroke-width: 2;/)
  })

  it('sits between the screens and the AI questions, and is not in the top menu', () => {
    const page = fs.readFileSync(path.join(dir, 'FrontPage.tsx'), 'utf8')
    const at = (words: string) => page.indexOf(words)
    expect(at('Everyone sees their part.')).toBeLessThan(at('<Doors />'))
    expect(at('<Doors />')).toBeLessThan(at('Ask your business in plain words.'))
    expect(page + drawn).not.toContain('href="#door-to-door"')
  })
})
