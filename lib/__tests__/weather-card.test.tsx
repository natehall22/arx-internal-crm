/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { render, screen, waitFor } from '@testing-library/react'

import WeatherCard from '@/components/weather/WeatherCard'
import { loadSchedule } from '@/lib/schedule-load'
import { defaultLimits, type DayForecast } from '@/lib/weather-work'
import { addDaysYmd } from '@/lib/service-plans'

jest.mock('@/lib/schedule-load', () => ({ loadSchedule: jest.fn() }))

const trades = [{ slug: 'roofing', label: 'Roofing' }]
const day = (i: number, rain: number): DayForecast => ({ day: addDaysYmd('2026-03-10', i), high: 60, low: 40, icon: 'rain', rain: { v: rain, full: true }, wind: { v: 5, full: true }, gust: { v: 8, full: true } })
const answer = (over: object) => ({ status: 'ok', near: 'Kannapolis', canSetAddress: true, today: '2026-03-10', visitsOn: false, limits: defaultLimits(true, trades), trades, days: Array.from({ length: 7 }, (_, i) => day(i, i === 2 ? 70 : 0)), ...over })
const serve = (status: number, body: unknown) => (global.fetch = jest.fn(async () => ({ ok: status < 400, status, json: async () => body })) as never)
const job = (id: string, date: string) => ({ id, job_id: id, trade: 'roofing', status: 'scheduled', scheduled_date: date, install_days: 1 })
const schedule = (over: object = {}) => (loadSchedule as jest.Mock).mockResolvedValue({ scheduled: [job('a', '2026-03-12'), job('b', '2026-03-12')], queue: [job('q', '2026-03-12')], visits: [], trades, visitsFailed: false, moreVisits: false, ...over })

beforeEach(() => jest.clearAllMocks())

const columns = () => screen.getAllByTestId('weather-day')

it('one line when something is wrong, then seven day columns that say everything out loud', async () => {
  serve(200, answer({}))
  schedule()
  render(<WeatherCard />)
  const top = await screen.findByTestId('weather-warning')
  expect(top).toHaveTextContent('2 roofs Thursday, 70% rain')
  expect(top).not.toHaveTextContent('more')
  expect(top.getAttribute('href')).toContain('at=wo%3Aa%402026-03-12+wo%3Ab%402026-03-12')
  expect(loadSchedule).toHaveBeenCalledWith('2026-03-10', '2026-03-16', false, { readOnly: true })
  expect(screen.getByText('Weather · Kannapolis')).toBeInTheDocument()
  expect(columns()).toHaveLength(7)
  const thursday = screen.getByRole('link', { name: 'Thursday, high 60, low 40, 70% rain, gusts 8, 2 jobs' })
  expect(thursday).toHaveTextContent('Thu')
  expect(thursday).toHaveTextContent('60°')
  expect(thursday).toHaveTextContent('2 jobs')
  expect(thursday.getAttribute('href')).toBe(top.getAttribute('href'))
  expect(thursday.className).toContain('bg-cc-amber')
  // No lows, no "Good" to read.
  expect(screen.queryByText(/40°|Good/)).toBeNull()
  // The first column is today, by name.
  expect(columns()[0]).toHaveTextContent('Today')
  // Wednesday is a free workday, Saturday an empty weekend.
  expect(columns()[1]).toHaveTextContent('Open')
  expect(columns()[1].getAttribute('href')).toBe('/ops/schedule?view=week&day=2026-03-11')
  expect(columns()[4]).toHaveTextContent('–')
})

it('a workday with nothing booked but over a limit says why instead of "Open", untinted', async () => {
  serve(200, answer({ days: Array.from({ length: 7 }, (_, i) => day(i, i === 1 || i === 4 ? 90 : 0)) }))
  schedule()
  render(<WeatherCard />)
  const wednesday = await screen.findByRole('link', { name: 'Wednesday, high 60, low 40, 90% rain, gusts 8, rain' })
  expect(wednesday).toHaveTextContent('Rain')
  expect(wednesday).not.toHaveTextContent('Open')
  expect(wednesday.className).not.toContain('bg-cc-')
  expect(screen.queryByTestId('weather-warning')).toBeNull()
  // A weekend stays a weekend.
  expect(columns()[4]).toHaveTextContent('–')
})

it('nothing wrong: no line at all', async () => {
  serve(200, answer({ days: Array.from({ length: 7 }, (_, i) => day(i, 0)) }))
  schedule()
  render(<WeatherCard />)
  expect(await screen.findByRole('link', { name: /Thursday, .* 2 jobs/ })).toBeInTheDocument()
  expect(screen.queryByTestId('weather-warning')).toBeNull()
})

it('two problems on a day: the worst is named, the rest counted, and a strong one is red', async () => {
  serve(200, answer({ days: Array.from({ length: 7 }, (_, i) => (i === 2 ? { ...day(i, 70), high: 36, gust: { v: 31, full: true } } : day(i, 0))) }))
  schedule()
  render(<WeatherCard />)
  const top = await screen.findByTestId('weather-warning')
  expect(top).toHaveTextContent('2 roofs Thursday, cold, high 36°')
  // "+2" to the eye, "+2 more" to a screen reader.
  expect(top).toHaveAccessibleName('2 roofs Thursday, cold, high 36° +2 more')
  const thursday = screen.getByRole('link', { name: 'Thursday, high 36, low 40, 70% rain, 31 mph gusts, cold, 2 jobs' })
  expect(thursday.className).toContain('bg-cc-red')
})

it('a lawn company’s steady-wind warning is named on the day it tints', async () => {
  const lawn = [{ slug: 'spraying', label: 'Spraying' }]
  serve(200, answer({ trades: lawn, limits: defaultLimits(false, lawn), days: Array.from({ length: 7 }, (_, i) => ({ ...day(i, 0), wind: { v: i === 2 ? 18 : 5, full: true } })) }))
  schedule({ scheduled: [{ ...job('a', '2026-03-12'), trade: 'spraying' }], queue: [], trades: lawn })
  render(<WeatherCard />)
  const thursday = await screen.findByRole('link', { name: 'Thursday, high 60, low 40, 0% rain, 18 mph wind, 1 job' })
  expect(thursday.className).toContain('bg-cc-amber')
})

it.each(['failed', 'no_address', 'bad_address'] as const)('%s: the title and why, never seven empty rows', async (status) => {
  serve(200, answer({ status, days: [] }))
  schedule()
  render(<WeatherCard />)
  expect(await screen.findByText(status === 'failed' ? 'Forecast couldn’t load' : /your business address/)).toBeInTheDocument()
  expect(screen.queryAllByTestId('weather-day')).toHaveLength(0)
  expect(screen.queryByText(/^Weather · /)).toBeNull()
})

it('takes its full height from the first paint, and a warning joins the title\'s row instead of adding one', async () => {
  serve(200, answer({}))
  schedule()
  const { container } = render(<WeatherCard visits />)
  const card = container.querySelector('[data-testid="weather-card"] > *')!
  const [head, strip] = Array.from(card.children)
  expect(screen.queryAllByTestId('weather-day')).toHaveLength(0)
  expect(head.className).toContain('min-h-[38px]')
  expect(strip.className).toContain('min-h-[76px]')
  expect(strip.className).toContain('[@container(max-width:767px)]:min-h-[91px]')
  expect(head).toContainElement(await screen.findByTestId('weather-warning'))
  expect(strip).toContainElement(columns()[0])
  expect(card.children).toHaveLength(2)
})

it('jobs never wait on the forecast', async () => {
  global.fetch = jest.fn((url: string) => (url.endsWith('company=1') ? Promise.resolve({ ok: true, status: 200, json: async () => answer({}) }) : new Promise(() => undefined))) as never
  schedule()
  render(<WeatherCard />)
  expect(await screen.findByRole('link', { name: 'Thursday, 2 jobs' })).toBeInTheDocument()
  expect(screen.queryByTestId('weather-warning')).toBeNull()
})

it('a failed schedule claims no open or good days', async () => {
  serve(200, answer({}))
  ;(loadSchedule as jest.Mock).mockRejectedValue(new Error('x'))
  render(<WeatherCard />)
  expect(await screen.findByText('Schedule couldn’t load')).toBeInTheDocument()
  expect(screen.queryByText('Open')).toBeNull()
  expect(screen.queryByText(/jobs?$/)).toBeNull()
})

it('no address links to the address box for someone who can save it, and only asks otherwise', async () => {
  serve(200, answer({ status: 'no_address', days: [] }))
  schedule()
  const first = render(<WeatherCard />)
  const link = await screen.findByRole('link', { name: 'Add your business address for weather' })
  expect(link.getAttribute('href')).toBe('/admin/settings?fix=spot&at=company%3Amissing_company_address&why=Add+your+address')
  first.unmount()
  serve(200, answer({ status: 'no_address', days: [], canSetAddress: false }))
  render(<WeatherCard />)
  expect(await screen.findByText('Ask an admin to add the business address')).toBeInTheDocument()
  expect(screen.queryByRole('link')).toBeNull()
})

it('a person without the schedule sees nothing', async () => {
  serve(403, { error: 'Forbidden' })
  const { container } = render(<WeatherCard />)
  await waitFor(() => expect(container).toBeEmptyDOMElement())
})
