/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { render, screen, waitFor } from '@testing-library/react'

import WeatherCard from '@/components/weather/WeatherCard'
import { loadSchedule } from '@/lib/schedule-load'
import { defaultLimits, type DayForecast } from '@/lib/weather-work'
import { addDaysYmd } from '@/lib/service-plans'

jest.mock('@/lib/schedule-load', () => ({ loadSchedule: jest.fn() }))

const trades = [{ slug: 'roofing', label: 'Roofing' }]
const day = (i: number, rain: number): DayForecast => ({ day: addDaysYmd('2026-03-10', i), high: 60, low: 40, icon: 'rain', rain: { v: rain, full: true }, wind: { v: 5, full: true }, gust: { v: 8, full: true }, warmest: { v: 60, full: true } })
const answer = (over: object) => ({ status: 'ok', near: 'Kannapolis', canSetAddress: true, today: '2026-03-10', visitsOn: false, limits: defaultLimits(true, trades), trades, days: Array.from({ length: 7 }, (_, i) => day(i, i === 2 ? 70 : 0)), ...over })
const serve = (status: number, body: unknown) => (global.fetch = jest.fn(async () => ({ ok: status < 400, status, json: async () => body })) as never)
const job = (id: string, date: string) => ({ id, job_id: id, trade: 'roofing', status: 'scheduled', scheduled_date: date, install_days: 1 })
const schedule = (over: object = {}) => (loadSchedule as jest.Mock).mockResolvedValue({ scheduled: [job('a', '2026-03-12'), job('b', '2026-03-12')], queue: [job('q', '2026-03-12')], visits: [], trades, visitsFailed: false, moreVisits: false, ...over })

beforeEach(() => jest.clearAllMocks())

it('warns on top, counts only the scheduled rows the schedule route gave this viewer, and links to that day', async () => {
  serve(200, answer({}))
  schedule()
  render(<WeatherCard />)
  const top = await screen.findByTestId('weather-warning')
  expect(top).toHaveTextContent('2 roofs on Thursday, 70% rain')
  expect(top.getAttribute('href')).toContain('at=wo%3Aa%402026-03-12+wo%3Ab%402026-03-12')
  expect(screen.getAllByText('Open day')).toHaveLength(4)
  expect(screen.getByText('2 jobs')).toBeInTheDocument()
  expect(loadSchedule).toHaveBeenCalledWith('2026-03-10', '2026-03-16', false, { readOnly: true })
  expect(screen.getByText('Near Kannapolis')).toBeInTheDocument()
  // 10 and 11, 13 and 16 are weekdays; 14 and 15 March 2026 are the weekend.
  expect(screen.getAllByText('Weekend')).toHaveLength(2)
})

it.each(['failed', 'no_address', 'bad_address'] as const)('%s: the title and why, never seven empty rows', async (status) => {
  serve(200, answer({ status, days: [] }))
  schedule()
  render(<WeatherCard />)
  expect(await screen.findByText(status === 'failed' ? 'Forecast couldn’t load' : /your business address/)).toBeInTheDocument()
  expect(screen.getByText('Weather and work')).toBeInTheDocument()
  expect(screen.queryAllByTestId('weather-day')).toHaveLength(0)
  expect(screen.queryByText(/^Near /)).toBeNull()
})

it('jobs never wait on the forecast', async () => {
  global.fetch = jest.fn((url: string) => (url.endsWith('company=1') ? Promise.resolve({ ok: true, status: 200, json: async () => answer({}) }) : new Promise(() => undefined))) as never
  schedule()
  render(<WeatherCard />)
  expect(await screen.findByText('2 jobs')).toBeInTheDocument()
  expect(screen.queryByText('Good')).toBeNull()
})

it('two warnings on one day are two pills', async () => {
  serve(200, answer({ days: Array.from({ length: 7 }, (_, i) => (i === 2 ? { ...day(i, 70), gust: { v: 31, full: true } } : day(i, 0))) }))
  schedule()
  render(<WeatherCard />)
  const rain = await screen.findByText('70% rain', { selector: 'span' })
  const gust = screen.getByText('31 mph gusts', { selector: 'span' })
  expect(rain).not.toBe(gust)
  expect(rain.className).toContain('whitespace-nowrap')
  expect(gust.className).toContain('whitespace-nowrap')
})

it('a failed schedule claims no open or good days', async () => {
  serve(200, answer({}))
  ;(loadSchedule as jest.Mock).mockRejectedValue(new Error('x'))
  render(<WeatherCard />)
  expect(await screen.findByText('Schedule couldn’t load')).toBeInTheDocument()
  expect(screen.queryByText('Open day')).toBeNull()
  expect(screen.queryByText('Good')).toBeNull()
})

it('no address links to the address box for someone who can save it, and only asks otherwise', async () => {
  serve(200, answer({ status: 'no_address', days: [] }))
  schedule()
  const first = render(<WeatherCard />)
  const link = await screen.findByRole('link', { name: 'Add your business address to see the weather' })
  expect(link.getAttribute('href')).toBe('/admin/settings?fix=spot&at=company%3Amissing_company_address&why=Add+your+address')
  first.unmount()
  serve(200, answer({ status: 'no_address', days: [], canSetAddress: false }))
  render(<WeatherCard />)
  expect(await screen.findByText('Ask the owner to add the business address')).toBeInTheDocument()
  expect(screen.queryByRole('link')).toBeNull()
})

it('a person without the schedule sees nothing', async () => {
  serve(403, { error: 'Forbidden' })
  const { container } = render(<WeatherCard />)
  await waitFor(() => expect(container).toBeEmptyDOMElement())
})
