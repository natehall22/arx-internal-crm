/** @jest-environment node */
import { FAIL_TTL_MS, clearForecastCache, companySpot, fetchGridForecast, matchesAddress } from '@/lib/weather-forecast'
import { geocodeAddress } from '@/lib/lead-map-pin'
import { getOrgBrandResult } from '@/lib/org-brand'
import { mergeOrgSettings } from '@/lib/org-settings'

jest.mock('@/lib/lead-map-pin', () => ({ geocodeAddress: jest.fn() }))
jest.mock('@/lib/weather-nws', () => ({ NWS_USER_AGENT: 'test (contact)', NWS_TIMEOUT_MS: 8000 }))
jest.mock('@/lib/org-brand', () => ({ getOrgBrandResult: jest.fn() }))
jest.mock('@/lib/org-settings', () => ({ mergeOrgSettings: jest.fn(async () => ({ error: null })) }))

const geocode = geocodeAddress as jest.Mock
const brand = getOrgBrandResult as jest.Mock
const save = mergeOrgSettings as jest.Mock
const admin = {} as never
const addresses: Record<string, string> = { a: '1 Alpha Way, Alphaville, NC', b: '2 Beta Rd\nBetatown, SC' }
const hit = (over: object = {}) => ({ lat: 1, lng: 2, partial: false, state: 'NC', stateName: 'North Carolina', zip: '28081', ...over })

beforeEach(() => {
  clearForecastCache()
  jest.clearAllMocks()
  brand.mockImplementation(async (_c, orgId: string) => ({ ok: true, brand: { address: addresses[orgId] ?? '' } }))
  geocode.mockImplementation(async (address: string) => (address.startsWith('1') ? hit() : hit({ lat: 3, lng: 4, state: 'SC', stateName: 'South Carolina' })))
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('companySpot', () => {
  it('two companies never share a location; each save goes to its own company', async () => {
    expect(await companySpot(admin, 'a', {})).toEqual({ status: 'ok', lat: 1, lng: 2 })
    expect(await companySpot(admin, 'b', {})).toEqual({ status: 'ok', lat: 3, lng: 4 })
    expect(save.mock.calls.map((c) => [c[1], c[2].weatherSpot.address, c[3].path])).toEqual([['a', addresses.a, ['scheduling']], ['b', '2 Beta Rd, Betatown, SC', ['scheduling']]])
  })

  it('uses the saved spot until the address changes', async () => {
    const stored = { weatherSpot: { address: addresses.a, lat: 9, lng: 9 } }
    expect(await companySpot(admin, 'a', stored)).toEqual({ status: 'ok', lat: 9, lng: 9 })
    expect(geocode).not.toHaveBeenCalled()
    expect(await companySpot(admin, 'b', stored)).toEqual({ status: 'ok', lat: 3, lng: 4 })
  })

  it('no address, an unreadable company and an unplaceable address are answers, not a spot', async () => {
    expect(await companySpot(admin, 'none', {})).toEqual({ status: 'no_address' })
    brand.mockResolvedValueOnce({ ok: false, brand: { address: 'somebody else' } })
    expect(await companySpot(admin, 'a', {})).toEqual({ status: 'failed' })
    geocode.mockResolvedValue(null)
    expect(await companySpot(admin, 'a', {})).toEqual({ status: 'failed' })
    expect(await companySpot(admin, 'a', {})).toEqual({ status: 'failed' })
    expect(geocode).toHaveBeenCalledTimes(1)
    expect(geocode.mock.calls[0][1]).toEqual({ timeoutMs: expect.any(Number) })
    expect(save).not.toHaveBeenCalled()
  })

  it('a match in the wrong place is refused, said so, and nothing is saved', async () => {
    geocode.mockResolvedValue(hit({ partial: true }))
    expect(await companySpot(admin, 'a', {})).toEqual({ status: 'bad_address' })
    expect(await companySpot(admin, 'a', {})).toEqual({ status: 'bad_address' })
    expect(geocode).toHaveBeenCalledTimes(1)
    expect(save).not.toHaveBeenCalled()
  })

  it('a spot that could not be saved is not geocoded again on every view', async () => {
    save.mockResolvedValue({ error: 'no' })
    for (let i = 0; i < 3; i++) expect(await companySpot(admin, 'a', {})).toEqual({ status: 'ok', lat: 1, lng: 2 })
    expect(geocode).toHaveBeenCalledTimes(1)
  })
})

describe('matchesAddress', () => {
  it.each([
    ['123 Main St, Kannapolis, NC 28081', {}, true],
    ['123 Main St, Kannapolis, North Carolina 28081-1234, USA', {}, true],
    ['123 Main St, Kannapolis, NC', {}, true],
    ['123 Main St Kannapolis nc', {}, true],
    ['123 Main St, Kannapolis 28081', {}, true],
    ['123 Main St, Kannapolis, NC 28081', { partial: true }, false],
    ['123 Main St, Kannapolis, NC 28081', { zip: '28202' }, false],
    ['123 Main St, Kannapolis, NC 28081', { zip: null }, false],
    ['123 Main St, Springfield, IL 28081', {}, false],
    ['123 Main St, Kannapolis, SC', {}, false],
    ['123 Main St, Kannapolis', {}, false],
    ['123 Main St', {}, false],
    ['123 Main St, Kannapolis, NC', { state: null, stateName: null }, false],
  ])('%s %j', (address, over, expected) => {
    expect(matchesAddress(address, hit(over))).toBe(expected)
  })
})

describe('fetchGridForecast', () => {
  const url = 'https://api.weather.gov/gridpoints/GSP/1,2'
  const ok = (body: unknown) => ({ ok: true, json: async () => body }) as Response
  const answers = () => jest.fn(async (u: string) => ok(u.includes('/points/') ? { properties: { forecastGridData: url, relativeLocation: { properties: { city: 'Kannapolis' } } } } : { properties: { temperature: { values: [{}] } } }))

  it('reads once per grid cell per hour, with a contact user agent and a timeout', async () => {
    const f = answers()
    global.fetch = f as never
    expect(await fetchGridForecast(35.22711234, -80.84)).toMatchObject({ near: 'Kannapolis' })
    expect(await fetchGridForecast(35.22711234, -80.84)).toMatchObject({ near: 'Kannapolis' })
    expect(f).toHaveBeenCalledTimes(2)
    expect(f.mock.calls[0][0]).toBe('https://api.weather.gov/points/35.2271,-80.8400')
    expect((f.mock.calls[0] as unknown[])[1]).toMatchObject({ headers: { 'User-Agent': expect.any(String) }, signal: expect.anything() })
  })

  it.each([
    ['a network failure', jest.fn(async () => { throw new Error('timeout') })],
    ['an error status', jest.fn(async () => ({ ok: false }) as Response)],
    ['an empty grid', jest.fn(async (u: string) => ok(u.includes('/points/') ? { properties: { forecastGridData: url } } : { properties: {} }))],
    ['a link somewhere else', jest.fn(async () => ok({ properties: { forecastGridData: 'https://example.com/x' } }))],
  ])('%s is null, is not asked again for a few minutes, then is', async (_n, f) => {
    jest.useFakeTimers()
    global.fetch = f as never
    expect(await fetchGridForecast(1, 2)).toBeNull()
    const good = answers()
    global.fetch = good as never
    expect(await fetchGridForecast(1, 2)).toBeNull()
    expect(good).not.toHaveBeenCalled()
    jest.advanceTimersByTime(FAIL_TTL_MS + 1)
    expect(await fetchGridForecast(1, 2)).not.toBeNull()
    jest.useRealTimers()
  })
})
