/** Team Coaching on screen: a failed load or save is said, never "Saved!" or a 0; one person's form never starts from another's numbers. */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

jest.mock('@/components/Nav', () => function Stub() { return null })
jest.mock('recharts', () => new Proxy({}, { get: () => () => null }))
import CoachingClient from '@/app/reports/coaching/CoachingClient'

const counts = { sets: 4, booked: 4, sits: 2, sales: 1 }
const rep = (id: string, name: string) => ({ id, name, role: 'rep', close: { rate: 0.19, sample: 64, days: 180 }, totals: counts, buckets: [{ label: 'Dec', ...counts }] })
const MONTH = {
  kind: 'closer', shape: 'field', words: { sets: 'Sets', sits: 'Sits', visits: 'Inspections' }, compared: ['team'], fewer: null, freshForMs: 600_000, goal: null, next: { label: 'January 2027', workdays: 21 }, rates: { setToSit: { rate: 0.75, sample: 40 }, sitToSale: { rate: 0.2, sample: 30 } }, outlook: { likely: 2, high: 4, bestStretch: 5 }, best: { sits: { count: 12, label: 'June' } }, oddSales: { noResult: 0, earlier: 0 }, salesNoSit: 0, month: { label: 'December 2026', daysLeft: 11, workdays: 9, counts: { sets: 0, booked: 6, sits: 4, sales: 1 }, quotes: 0, doors: 0 }, lately: { days: 90, counts: { sets: 0, booked: 40, sits: 30, sales: 6 }, quotes: 0, doors: 0 },
  sold: null, thin: [], empty: false, ahead: null, watch: null, seesTeam: true, same: { sitToSale: ['past'] }, sells: true, newHere: false, ownBooked: 9, fedBySetters: false, teamRates: {}, doneSoFar: 30, unsaved: 0, noSits: false, salesCounted: 6, sisuGoal: false, setsPerWeek: null,
  step: { key: 'sitToSale', against: 'team', now: { value: 0.2, sample: 30, days: 90 }, then: { value: 0.45, sample: 100, days: 90 }, gain: { count: 2.5, of: 'sales', dollars: null } },
}
let put: { ok: boolean; body: Record<string, unknown> }
let trendOk = true
let goalsOk = true
let month: Record<string, unknown> | null
let sent: Array<Record<string, unknown>> = []
beforeEach(() => {
  put = { ok: true, body: { goals: {} } }; trendOk = true; goalsOk = true; sent = []; month = MONTH
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const reply = (ok: boolean, body: unknown) => ({ ok, status: ok ? 200 : 500, json: async () => body })
    if (init?.method === 'PUT') { sent.push(JSON.parse(String(init.body))); return reply(put.ok, put.body) }
    if (url.includes('/trend')) return trendOk ? reply(true, { members: [rep('a', 'Ana'), rep('b', 'Ben')], team: rep('t', 'Team'), regions: {} }) : reply(false, { error: 'The numbers could not be loaded. Try again.' })
    if (url.includes('/forecast')) return reply(!!month, month)
    if (!goalsOk) return reply(false, { error: 'The goals could not be loaded. Try again.' })
    return reply(true, { goals: url.includes('userId=a') ? { annual_income_goal: 90000, avg_deal_value: 12000 } : null, commissionRate: url.includes('userId=a') ? 9 : null })
  }) as never
})
afterEach(() => jest.restoreAllMocks())
const show = () => render(<CoachingClient currentUserId="m" currentUserName="Max" currentUserRole="sales_manager" isManager />)
const open = async (name: RegExp) => { fireEvent.click(await screen.findByRole('button', { name })); return screen.findByRole('button', { name: 'Save Goals' }) }

it('a failed save shows the server’s reason; a good one says Saved!', async () => {
  show()
  put = { ok: false, body: { error: 'numeric field overflow' } }
  fireEvent.click(await open(/Ana/))
  expect((await screen.findByRole('alert')).textContent).toBe('Not saved. numeric field overflow')
  expect(screen.queryByText('Saved!')).toBeNull()
  put = { ok: true, body: { goals: {} } }
  fireEvent.click(screen.getByRole('button', { name: 'Save Goals' }))
  await screen.findByText('Saved!')
  expect(screen.queryByRole('alert')).toBeNull()
})
it('says above the table that the close rate does not follow the dates', async () => {
  show()
  await screen.findByRole('button', { name: /Ana/ })
  expect(screen.getByText('Close rate looks back up to a year, not just the dates above.')).toBeTruthy()
})
it('the next person’s form starts empty, not with the last one’s goal', async () => {
  show()
  await open(/Ana/)
  await screen.findByDisplayValue('90000')
  fireEvent.click(screen.getByRole('button', { name: /Back/ }))
  fireEvent.click(await open(/Ben/))
  await waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0]).toMatchObject({ userId: 'b', annual_income_goal: null })
})
it('a slow answer for one person never lands on the next person’s form, and the save names who the form is for', async () => {
  const slow: Array<() => void> = []
  const real = global.fetch as unknown as (u: string, i?: RequestInit) => Promise<unknown>
  global.fetch = jest.fn((u: string, i?: RequestInit) => (!i?.method && u.includes('goals?userId=a') ? new Promise((done) => slow.push(() => done(real(u, i)))) : real(u, i))) as never
  show()
  fireEvent.click(await screen.findByRole('button', { name: /Ana/ }))
  expect(screen.queryByRole('button', { name: 'Save Goals' })).toBeNull() // nothing to save while Ana's form loads
  fireEvent.click(screen.getByRole('button', { name: /Back/ }))
  const button = await open(/Ben/)
  await act(async () => { slow.forEach((go) => go()) })
  expect(screen.queryByDisplayValue('90000')).toBeNull()
  fireEvent.click(button)
  await waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0]).toMatchObject({ userId: 'b', annual_income_goal: null })
})
it('a slow answer for the old period never replaces the new one', async () => {
  show()
  await screen.findByRole('button', { name: /Ana/ })
  const slow: Array<() => void> = []
  const reply = (name: string) => ({ ok: true, json: async () => ({ members: [rep('z', name)], team: rep('t', 'Team'), regions: {} }) })
  global.fetch = jest.fn((u: string) => (u.includes('lookback=6mo') ? new Promise((done) => slow.push(() => done(reply('Old period')))) : Promise.resolve(u.includes('/trend') ? reply('New period') : { ok: true, json: async () => ({ goals: null }) }))) as never
  fireEvent.change(screen.getByLabelText('Period'), { target: { value: '6mo' } })
  fireEvent.change(screen.getByLabelText('Period'), { target: { value: '4w' } })
  await screen.findByRole('button', { name: /New period/ })
  await act(async () => { slow.forEach((go) => go()) })
  expect(screen.queryByRole('button', { name: /Old period/ })).toBeNull()
})
it('goals that did not load cannot be saved over', async () => {
  goalsOk = false
  show()
  const button = await open(/Ana/)
  await screen.findByText('The goals could not be loaded. Try again.')
  expect((button as HTMLButtonElement).disabled).toBe(true)
})
it('numbers that did not load: the reason and Try again, no table', async () => {
  trendOk = false
  show()
  await screen.findByText('The numbers could not be loaded. Try again.')
  expect([screen.queryByText('Sets'), screen.queryByText('No team members found.')]).toEqual([null, null])
  trendOk = true
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await screen.findByRole('button', { name: /Ana/ })
})

describe('one person’s month', () => {
  it('no dollars for a viewer without them: counts, the goal in sales, and the one step', async () => {
    show()
    await open(/Ana/)
    expect((await screen.findByTestId('coach-month')).textContent).toBe('1 sale so far this month, with 11 days left.')
    // The goal's working joins it once the form has loaded; the rate that is behind stays the one step.
    await waitFor(() => expect(screen.getByTestId('coach-step').textContent).toContain('December: 6 more sales takes'))
    expect(screen.getByTestId('coach-say').textContent).toBe('20% of sits end in a sale. The rest of the team: 45%. Sit in on their next two inspections and see where the sale stops.')
    // The working is closed until asked for, and the advice comes before the month and its counts.
    expect(screen.getByText('How this is worked out').closest('details')!.open).toBe(false)
    expect(screen.getByTestId('coach-step').compareDocumentPosition(screen.getByTestId('coach-month')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const step = screen.getByTestId('coach-step').textContent
    expect(step).toContain('Coach this: Close rate')
    expect(step).toContain('20% of sits end in a sale (6 of 30, last 90 days). The rest of the team: 45% (45 of 100, last 90 days).')
    expect(step).not.toContain('$')
  })
  it('a finish that was not earned has no row at all', async () => {
    month = { ...MONTH, sold: { soFar: 12500, likely: null, low: null, high: null, why: 'no_better', tested: null }, step: null }
    show()
    await open(/Ana/)
    expect((await screen.findByTestId('coach-month')).textContent).toBe('Sold $12,500 so far this month, with 11 days left.')
    expect(screen.queryByText('Likely finish')).toBeNull()
  })
  it('opening the same person again does not ask again', async () => {
    show()
    await open(/Ana/)
    await screen.findByTestId('coach-month')
    fireEvent.click(screen.getByRole('button', { name: /Back/ }))
    await open(/Ana/)
    await screen.findByTestId('coach-month')
    const asked = () => (global.fetch as jest.Mock).mock.calls.filter(([u]) => String(u).includes('/forecast?userId=a')).length
    expect(asked()).toBe(1)
    // Past its time (ten minutes, or the company's midnight), it is asked for again.
    const later = Date.now() + 600_001
    jest.spyOn(Date, 'now').mockReturnValue(later)
    fireEvent.click(screen.getByRole('button', { name: /Back/ }))
    await open(/Ana/)
    await waitFor(() => expect(asked()).toBe(2))
  })
  it('a failed read is said, with a way to try again; the group view asks for nobody', async () => {
    month = null
    show()
    await open(/Ana/)
    expect(await screen.findByText('This month could not be loaded.')).toBeTruthy()
    month = MONTH
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByTestId('coach-month')
    fireEvent.click(screen.getByRole('button', { name: /Back/ }))
    const asked = () => (global.fetch as jest.Mock).mock.calls.filter(([u]) => String(u).includes('/forecast')).length
    const before = asked()
    fireEvent.click(screen.getByRole('button', { name: /See the team/ }))
    await screen.findByText('Goals are per person')
    expect(asked()).toBe(before)
  })
})

it('the table and the team tile show the matched close rate, never sales over sits, and a dash under 20 sits', async () => {
  // 1 sale over 2 sits in the period would have read 50%.
  const real = global.fetch as unknown as (u: string, i?: RequestInit) => Promise<{ json: () => Promise<Record<string, unknown>> }>
  global.fetch = jest.fn(async (u: string, i?: RequestInit) => {
    const res = await real(u, i)
    if (!u.includes('/trend')) return res
    const body = await res.json()
    const members = (body.members as Record<string, unknown>[]).map((m) => (m.id === 'b' ? { ...m, close: { rate: null, sample: 6, days: null } } : m))
    return { ...res, json: async () => ({ ...body, members }) }
  }) as never
  show()
  const rows = await screen.findAllByRole('button', { name: /Ana|Ben/ })
  // Equal sales: the better close rate is first, and "too few to say" is last.
  expect(rows.map((x) => x.textContent!.match(/Ana|Ben/)![0])).toEqual(['Ana', 'Ben'])
  expect(rows[0].textContent).toContain('19%')
  expect(rows[1].textContent).toContain('Close rate —')
  expect(screen.getByText('12 of 64 sits signed, last 180 days')).toBeTruthy()
  expect(document.body.textContent).not.toContain('50% close')
})

it('closers and setters apart, who needs help first, and what to work on; a setter has no close rate', async () => {
  const row = (id: string, name: string, sales: number, label: string, rank: number, more = {}) => ({ ...rep(id, name), totals: { ...counts, sets: 9, booked: 7, sales }, workOn: { label, rank, task: rank < 4, note: null }, ...more })
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ members: [row('a', 'Top Seller', 9, 'Going well', 4), row('b', 'New Hire', 0, 'First 20 sits', 2), row('c', 'Needs Help', 1, 'Close rate', 0), row('d', 'Sam Setter', 2, 'Going well', 4, { setter: true })], team: rep('t', 'Team'), regions: {} }) })) as never
  show()
  const names = async (label: string) => within(await screen.findByRole('list', { name: label })).getAllByRole('button').map((x) => x.textContent!)
  const closers = await names('Closers')
  expect(closers.map((x) => x.match(/Top Seller|New Hire|Needs Help/)![0])).toEqual(['Needs Help', 'New Hire', 'Top Seller'])
  expect(closers[0]).toContain('Work on: Close rate')
  expect(closers[0]).toContain('Booked 7')
  // How it stands is not a task.
  expect(closers[2]).toContain('Going well')
  expect(closers[2]).not.toContain('Work on: Going well')
  const [setter] = await names('Setters')
  expect(setter).toContain('Set 9')
  expect(setter).not.toMatch(/Close rate|Booked|Sales/)
})
it('a company that sells by quote gets quotes columns, never booked or sits', async () => {
  const quoted = (id: string, name: string) => ({ ...rep(id, name), quotes: 12, close: { rate: 0.4, sample: 50, days: 180 }, workOn: { label: 'Quotes approved', rank: 0, task: true, note: null } })
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ members: [quoted('a', 'Ana')], team: quoted('t', 'Team'), regions: {}, shape: 'quotes' }) })) as never
  show()
  const list = await screen.findByRole('list', { name: 'People' })
  expect(list.textContent).toContain('Quotes sent 12 · Sales 1 · Approved 40%')
  expect(screen.getByText('20 of 50 quotes approved, last 180 days')).toBeTruthy()
  expect(document.body.textContent).not.toMatch(/Booked|Sits|Close rate/)
})
