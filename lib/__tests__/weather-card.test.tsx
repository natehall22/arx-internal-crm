/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { render, screen, waitFor } from '@testing-library/react'

import WeatherCard from '@/components/weather/WeatherCard'
import { loadSchedule } from '@/lib/schedule-load'
import { defaultLimits, type DayForecast } from '@/lib/weather-work'
import { addDaysYmd } from '@/lib/service-plans'

jest.mock('@/lib/schedule-load', () => ({ loadSchedule: jest.fn() }))

const trades = [{ slug: 'roofing', label: 'Roofing' }]
const day = (i: number, rain: number): DayForecast => ({ day: addDaysYmd('2026-03-10', i), high: 60, low: 40, icon: 'rain', rain: { v: rain, full: true }, wind: { v: 5, full: true }, gust: { v: 8, full: true }, cold: { v: 60, full: true } })
const answer = (over: object) => ({ status: 'ok', today: '2026-03-10', visitsOn: false, limits: defaultLimits(true, trades), trades, days: Array.from({ length: 7 }, (_, i) => day(i, i === 2 ? 70 : 0)), ...over })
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
  expect(screen.getAllByText('Open day')).toHaveLength(6)
  expect(screen.getByText('2 jobs')).toBeInTheDocument()
  expect(loadSchedule).toHaveBeenCalledWith('2026-03-10', '2026-03-16', false)
})

it('a failed forecast says so and never says Good', async () => {
  serve(200, answer({ status: 'failed', days: [] }))
  schedule()
  render(<WeatherCard />)
  expect(await screen.findByText('2 jobs')).toBeInTheDocument()
  expect(screen.getByText('Forecast couldn’t load')).toBeInTheDocument()
  expect(screen.queryByText('Good')).toBeNull()
})

it('a failed schedule claims no open or good days', async () => {
  serve(200, answer({}))
  ;(loadSchedule as jest.Mock).mockRejectedValue(new Error('x'))
  render(<WeatherCard />)
  expect(await screen.findByText('Schedule couldn’t load')).toBeInTheDocument()
  expect(screen.queryByText('Open day')).toBeNull()
  expect(screen.queryByText('Good')).toBeNull()
})

it('no address asks for one; a person without the schedule sees nothing', async () => {
  serve(200, answer({ status: 'no_address', days: [] }))
  schedule()
  const first = render(<WeatherCard />)
  expect(await screen.findByText('Add your business address in Settings')).toBeInTheDocument()
  first.unmount()
  serve(403, { error: 'Forbidden' })
  const { container } = render(<WeatherCard />)
  await waitFor(() => expect(container).toBeEmptyDOMElement())
})
