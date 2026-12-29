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
  const words = [DOORS.title, DOORS.say, DOORS.offline, DOORS.area, DOORS.price, DOORS.picture, ...DOORS.points.flatMap((p) => [p.title, p.body])].join(' ')

  it('takes its price from the pricing rows', () => {
    const addOn = PLANS.find((p) => p.name === 'Door-to-door')!
    expect(DOORS.price).toContain(`${addOn.price} a month`)
    expect(fs.readFileSync(path.join(dir, 'DoorMap.tsx'), 'utf8')).not.toContain('299')
  })

  it('reads for every trade, and leaves out what is a separate option', () => {
    expect(words).not.toMatch(/roof|insurance|storm|hail|solar|soft wash|\btick\b|ARX/i)
    expect(DOORS.points.length).toBeGreaterThanOrEqual(3)
    expect(DOORS.points.length).toBeLessThanOrEqual(4)
  })

  it('leads with territories, in four points, with no signal as one line under them', () => {
    expect(DOORS.points).toHaveLength(4)
    expect(DOORS.points[0].title).toBe('Give every rep their streets')
    expect(DOORS.points[0].body).toMatch(/assign it to reps or whole teams/)
    expect(DOORS.offline).toMatch(/no signal/)
  })

  it('draws the work area as the real map does, with no name on it', () => {
    const real = fs.readFileSync(path.join(process.cwd(), 'app/(canvass-app)/canvass/components/CanvassMap.tsx'), 'utf8')
    const drawn = fs.readFileSync(path.join(dir, 'DoorMap.tsx'), 'utf8')
    for (const value of ['0.92', '0.13']) {
      expect(real).toContain(value)
      expect(drawn).toContain(value)
    }
    expect(drawn).toContain('<polygon')
  })

  it('sits between the screens and the AI questions, and is not in the top menu', () => {
    const page = fs.readFileSync(path.join(dir, 'FrontPage.tsx'), 'utf8')
    const at = (words: string) => page.indexOf(words)
    expect(at('Everyone sees their part.')).toBeLessThan(at('id="door-to-door"'))
    expect(at('id="door-to-door"')).toBeLessThan(at('Ask your business in plain words.'))
    expect(page).not.toContain('href="#door-to-door"')
  })
})
