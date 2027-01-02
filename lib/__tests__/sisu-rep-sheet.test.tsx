/** @jest-environment jsdom */
// The person page (components/sisu/RepProfileModal.tsx): 0, 1 and 24 badges, contest wins, the next badge, "You vs", and
// what a tap on any badge says.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'

import { RepProfileModal, type PersonOpen } from '@/components/sisu/RepProfileModal'
import { harnessPerson } from '@/e2e/fixtures'

jest.mock('@/hooks/useOrgFeatures', () => ({ useOrgTimeZone: () => 'America/New_York' }))

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const sheet = () => screen.getAllByRole('dialog').at(-1)!
const text = () => (sheet().textContent ?? '').replace(/\s+/g, ' ')
const tap = async (name: string | RegExp, within_: HTMLElement = sheet()) => { fireEvent.click(within(within_).getAllByRole('button', { name })[0]); await flush() }
let asked: string[] = []

async function open(data: ReturnType<typeof harnessPerson> | null, person: Partial<PersonOpen> = {}, onClose = () => undefined) {
  asked = []
  global.fetch = jest.fn(async (url: string) => { asked.push(url); return { ok: !!data, json: async () => data } }) as never
  render(<RepProfileModal person={{ id: 'u2', name: 'Dana Kim', ...person }} viewerId="u1" onClose={onClose} />)
  await flush()
}
afterEach(cleanup)

describe('a person page', () => {
  it('shows their number, their places, and switches when one is tapped', async () => {
    await open(harnessPerson(), { from: { period: 'month', label: 'this month', place: 2, value: 12, unit: { one: 'sale', many: 'sales' } } })
    expect(text()).toContain('2nd this month')
    expect(text()).toContain('12 sales')
    await tap(/Week/)
    expect(text()).toContain('3rd this week')
    expect(text()).toContain('5 sales')
    expect(asked).toEqual(['/api/sisu/people/u2'])
  })
  it('asks for the board it was opened from', async () => {
    await open(harnessPerson(), { points: true, scope: 'team' })
    expect(asked).toEqual(['/api/sisu/people/u2?scope=team&metric=points'])
  })
  it('a contest keeps its own words', async () => {
    await open(harnessPerson(), { from: { period: null, label: 'in New Year Bash', place: 1, value: 9, unit: { one: 'sat', many: 'sat' } } })
    expect(text()).toContain('1st in New Year Bash')
  })
  it('the next badge is a ring and plain words, no "x of y"', async () => {
    await open(harnessPerson())
    const row = within(sheet()).getByRole('button', { name: 'About the 15 Sales badge' })
    expect(row.textContent).toContain('3 more sales to go')
    expect(row.querySelector('[data-ring="80"]')).not.toBeNull()
    expect(text()).not.toMatch(/12 of 15/)
    await tap('About the 15 Sales badge')
    for (const s of ['How to earn it', 'Close 15 sales in one month', '12sales this month', '3to go']) expect(text()).toContain(s)
  })
  it('no countable badge: no row', async () => {
    await open({ ...harnessPerson(), next: null })
    expect(text()).not.toContain('Next badge')
  })
  it('You vs them; hidden when there is nothing to compare (another role)', async () => {
    await open(harnessPerson())
    expect(within(sheet()).getByRole('region', { name: 'You vs Dana' }).textContent).toContain('You7')
    cleanup()
    await open(harnessPerson({ onBoard: false }))
    expect(text()).not.toContain('You vs')
    expect(text()).toContain('Not on the board yet')
  })
  it('0 badges', async () => {
    await open(harnessPerson({ badges: 0 }))
    expect(text()).toContain('No badges yet')
    expect(within(sheet()).queryByRole('button', { name: 'See all' })).toBeNull()
  })
  it('1 badge: no arrows, dots or See all', async () => {
    await open(harnessPerson({ badges: 1 }))
    expect(text()).toContain('1 badge')
    expect(within(sheet()).queryByRole('button', { name: /Next badge$/ })).toBeNull()
    expect(sheet().querySelector('[data-shelf-dots]')).toBeNull()
  })
  it('up to 7 badges are dots', async () => {
    await open(harnessPerson({ badges: 7 }))
    expect(sheet().querySelectorAll('[data-shelf-dots] > span')).toHaveLength(7)
  })
  it('24 badges: a count, arrows, keys, and See all with filters', async () => {
    await open(harnessPerson({ badges: 24 }))
    expect(text()).toContain('24 badges')
    expect(text()).toContain('1 of 24')
    await tap('Next badge')
    expect(text()).toContain('2 of 24')
    fireEvent.keyDown(within(sheet()).getByRole('group', { name: 'Badges, newest first' }), { key: 'ArrowLeft' })
    expect(text()).toContain('1 of 24')
    await tap('See all')
    const grid = () => within(sheet()).getByRole('list', { name: 'All badges' })
    expect(grid().children).toHaveLength(24)
    expect(text()).not.toContain('Next up') // not your own page
    await tap('Sales')
    expect(grid().children).toHaveLength(6)
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await flush()
    expect(text()).toContain('1 of 24')
  })
  it('your own page lists what is still to get, each tappable', async () => {
    await open(harnessPerson({ me: true, badges: 3 }), { id: 'u1' })
    await tap('See all')
    expect(text()).toContain('Next up')
    await tap('About the Comeback badge')
    expect(text()).toContain('Reach a 40% close rate')
    expect(text()).toContain('A manager gives this one.')
    expect(text()).not.toMatch(/to go/)
  })
  it('contest winner: x3 and each contest with its date', async () => {
    await open(harnessPerson({ badges: 1, wins: 3 }))
    expect(text()).toContain('Contest winner x3')
    await tap('About the Contest winner badge')
    for (const s of ['Earned by Dana Kim', 'How it was earned', 'Spring Sign-Up', 'Winter Push', 'Fall Finish']) expect(text()).toContain(s)
  })
  it('one win carries no x', async () => {
    await open(harnessPerson({ badges: 1, wins: 1 }))
    expect(text()).not.toContain('x1')
  })
  it('given by hand: says so, with the note on your own', async () => {
    await open(harnessPerson({ me: true, badges: 2 }))
    await tap('About the Star week badge')
    expect(text()).toContain('You earned this')
    expect(text()).toContain('Given by a manager')
    expect(text()).toContain('Note: Three neighbors called about you.')
  })
  it('has a Close button, and a failed load says so', async () => {
    const onClose = jest.fn()
    await open(null, {}, onClose)
    expect(text()).toContain('Could not load badges.')
    await tap('Close')
    expect(onClose).toHaveBeenCalled()
  })
})
