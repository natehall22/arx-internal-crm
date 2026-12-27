/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import { MoveSheet, NotAssignedTray } from '@/components/schedule/schedule-kit'
import { UNASSIGNED, dispatchCards, type DispatchCard } from '@/lib/dispatch'
import { monthWeeks, weekDays } from '@/lib/dispatch-week'
import { addDaysYmd } from '@/lib/service-plans'

const crews = [{ id: 'c1', name: 'One', services: [], phone: null, schedulingEmail: null }]
const card = (): DispatchCard => dispatchCards({ day: '2027-01-01', today: '2026-12-01', scheduled: [], queue: [{ id: 'q', job_id: 'j', job_number: '26-0001', trade: 'siding', customer_name: 'Pat Lee', address_text: '1 Elm', job_status: 'sold' }], visits: [], tradeLabel: (s) => s })[0]
const booked = (day: string) => ({ id: `t-${day}`, job_id: 'x', job_number: '26-0002', trade: 'siding', customer_name: 'A', address_text: '2 Elm', scheduled_date: day, scheduled_time_start: null, install_days: 1, assigned_sub_id: 'c1', status: 'scheduled' })

const reads: string[] = []
/** The week read after the shown days: its Monday is a holiday and its Tuesday is already full. */
function serve(ok = true) {
  reads.length = 0
  global.fetch = jest.fn((url: string) => {
    reads.push(url)
    const start = new URL(url, 'http://x').searchParams.get('start') as string
    const body = url.includes('/availability') ? { source: 'no_token', subs: [] } : { subs: [{ id: 'c1', company_name: 'One' }], scheduled: [booked(addDaysYmd(start, 1))], unscheduled: [], holidays: { [start]: 'Founders Day' } }
    return Promise.resolve({ ok, status: ok ? 200 : 500, json: () => Promise.resolve(body) })
  }) as never
}
const onMove = jest.fn()
const show = (days: string[], today: string) => render(<MoveSheet card={card()} fromDay={null} crews={crews} days={days} today={today} dayHours={8} cellCardsOn={() => []} onMove={onMove} onClose={() => {}} />)
const pressed = () => document.querySelector('[aria-pressed="true"][aria-label]')?.getAttribute('aria-label') ?? null

it.each([
  ['a Sunday', weekDays('2026-12-21'), '2026-12-27'],
  ['a Saturday', weekDays('2026-12-21'), '2026-12-26'],
  ['a month ending on Sunday', monthWeeks('2027-01-01', 1).flat(), '2027-01-31'],
])('opened on %s: reads the next week, with its holiday and hours, and opens on the first working day that fits', async (_n, days, today) => {
  serve()
  show(days, today)
  const monday = addDaysYmd(days[days.length - 1], 1)
  // Monday is a holiday and Tuesday is full: Wednesday.
  await waitFor(() => expect(pressed()).toMatch(/^Wed/))
  expect(reads.some((u) => u.startsWith(`/api/ops/install-schedule?start=${monday}&end=${addDaysYmd(monday, 6)}&readOnly=1`))).toBe(true)
  // The weekend stays bookable by hand.
  for (const b of screen.getAllByRole('button', { name: /^Sun, .*weekend/ })) expect(b).toBeEnabled()
  fireEvent.click(screen.getByRole('button', { name: /^Tue/ }))
  expect(screen.getByRole('radio', { name: /One/ })).toHaveTextContent('Over by 8h')
  fireEvent.click(screen.getByRole('button', { name: /Founders Day/ }))
  fireEvent.click(screen.getByRole('radio', { name: /One/ }))
  fireEvent.click(screen.getByRole('button', { name: /^Book / }))
  await waitFor(() => expect(onMove).toHaveBeenLastCalledWith(expect.objectContaining({ holidays: { [monday]: 'Founders Day' }, target: { fromDay: null, day: monday, crew: 'c1' } })))
})

it('opened on a Monday: the week on screen is enough, nothing more is read', async () => {
  serve()
  show(weekDays('2026-12-28'), '2026-12-28')
  await waitFor(() => expect(pressed()).toMatch(/^Mon, Dec 28/))
  expect(reads).toEqual([])
})

it('if the next week cannot be read, no weekend is picked for you and any day can still be typed', async () => {
  serve(false)
  show(weekDays('2026-12-21'), '2026-12-27')
  await waitFor(() => expect(screen.queryByText('Loading next week…')).toBeNull())
  expect(pressed()).toBeNull()
  expect(screen.getByLabelText('Another day')).toBeEnabled()
  expect(screen.getAllByRole('button', { name: /^Sun/ })[0]).toBeEnabled()
})

it('closed and opened again: next week is read again, and the old hours suggest nothing', async () => {
  serve()
  const sheet = (c: DispatchCard | null) => <MoveSheet card={c} fromDay={null} crews={crews} days={weekDays('2026-12-21')} today="2026-12-27" dayHours={8} cellCardsOn={() => []} onMove={onMove} onClose={() => {}} />
  const view = render(sheet(card()))
  await waitFor(() => expect(pressed()).toMatch(/^Wed/))
  view.rerender(sheet(null))
  // Wednesday was booked in between.
  global.fetch = jest.fn((url: string) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(url.includes('/availability') ? { subs: [] } : { subs: [], scheduled: [booked('2026-12-29'), booked('2026-12-30')], unscheduled: [], holidays: { '2026-12-28': 'Founders Day' } }) })) as never
  view.rerender(sheet(card()))
  expect(pressed()).toBeNull()
  await waitFor(() => expect(pressed()).toMatch(/^Thu/))
})

it('next week’s visits fail while its jobs load: says so, never "Fits", no Best', async () => {
  serve()
  const jobs = global.fetch as jest.Mock
  global.fetch = jest.fn((url: string) => (url.startsWith('/api/ops/visits') ? Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) }) : jobs(url))) as never
  render(<MoveSheet visitsOn card={card()} fromDay={null} crews={crews} days={weekDays('2026-12-21')} today="2026-12-27" dayHours={8} cellCardsOn={() => []} onMove={onMove} onClose={() => {}} />)
  await screen.findByText('Visits couldn’t load, so hours here are job crews only.')
  await waitFor(() => expect(pressed()).toMatch(/^Tue/))
  const row = screen.getByRole('radio', { name: /One/ })
  // Jobs alone already put Tuesday over: that stays said.
  expect(row).toHaveTextContent('Over by 8h')
  fireEvent.click(screen.getByRole('button', { name: /^Wed/ }))
  expect(row).not.toHaveTextContent('Fits')
  expect(row).not.toHaveTextContent('Best')
  expect(row).toHaveAttribute('aria-checked', 'false')
})

it('work with a day and no crew opens on "No crew yet"; Best is only a tag, and Book moves the day alone', async () => {
  serve()
  const dated = { ...card(), start: '2026-12-28', column: UNASSIGNED }
  render(<MoveSheet card={dated} fromDay="2026-12-28" crews={crews} days={weekDays('2026-12-28')} today="2026-12-28" dayHours={8} cellCardsOn={() => []} onMove={onMove} onClose={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: /^Tue/ }))
  expect(screen.getByRole('radio', { name: 'No crew yet' })).toHaveAttribute('aria-checked', 'true')
  expect(screen.getByRole('radio', { name: /One/ })).toHaveTextContent('Best')
  fireEvent.click(screen.getByRole('button', { name: /^Book .*No crew yet/ }))
  await waitFor(() => expect(onMove).toHaveBeenLastCalledWith(expect.objectContaining({ target: { fromDay: '2026-12-28', day: '2026-12-29', crew: null } })))
})

it.each([
  ['a Sunday', '2026-12-27', true],
  ['a Friday with no room', '2026-12-25', false],
])('the tray on %s', (_n, today, offersNextWeek) => {
  const onMoveOpen = jest.fn()
  const full = dispatchCards({ day: today, today, scheduled: [booked(today)], queue: [], visits: [], tradeLabel: (s) => s })
  render(<NotAssignedTray items={[{ card: card(), soldAt: null, trade: 'siding', builder: null, development: null }]} today={today} trades={[]} crews={crews} fitDays={weekDays('2026-12-21').filter((d) => d >= today)} dayHours={8} cellCardsOn={() => full} canEdit held={null} onPick={() => {}} onOpen={() => () => {}} onMoveOpen={onMoveOpen} onPlace={() => {}} pending={{}} calendars={{ source: null, subs: null, rsvp: null, busy: () => false, spareWord: () => 'unbooked' }} />)
  if (offersNextWeek) {
    fireEvent.click(screen.getByRole('button', { name: /Next week: see days/ }))
    expect(onMoveOpen).toHaveBeenCalledTimes(1)
  } else {
    expect(screen.queryByText(/Next week/)).toBeNull()
    expect(screen.getByText('No Best: no crew has room on a day shown')).toBeInTheDocument()
  }
})
