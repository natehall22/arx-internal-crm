/** @jest-environment node */
import { __resetGoogleServerKeyWarningForTests, googleMapsServerKey, googleSolarServerKey, mapsServerKeySource } from '@/lib/google-server-key'

const KEYS = ['GOOGLE_MAPS_API_KEY', 'NEXT_PUBLIC_GOOGLE_MAPS_API_KEY', 'GOOGLE_SOLAR_API_KEY'] as const
const saved: Record<string, string | undefined> = {}
let warn: jest.SpyInstance

beforeEach(() => {
  for (const k of KEYS) { saved[k] = process.env[k]; delete process.env[k] }
  __resetGoogleServerKeyWarningForTests()
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => {
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
  warn.mockRestore()
})

test('server key wins, no warning', () => {
  process.env.GOOGLE_MAPS_API_KEY = 'srv'
  process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY = 'pub'
  expect(googleMapsServerKey()).toBe('srv')
  expect(mapsServerKeySource()).toBe('server')
  expect(warn).not.toHaveBeenCalled()
})

test('temporary fallback to the public key (KR-132) warns once per boot, by name only', () => {
  process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY = 'pub-secret-value'
  expect(googleMapsServerKey()).toBe('pub-secret-value')
  expect(googleMapsServerKey()).toBe('pub-secret-value')
  expect(mapsServerKeySource()).toBe('fallback')
  expect(warn).toHaveBeenCalledTimes(1)
  expect(String(warn.mock.calls[0][0])).not.toContain('pub-secret-value')
})

test('no key at all: null and "missing"', () => {
  expect(googleMapsServerKey()).toBeNull()
  expect(mapsServerKeySource()).toBe('missing')
})

test('Solar uses its own key, else the Maps server key path', () => {
  process.env.GOOGLE_SOLAR_API_KEY = 'sol'
  process.env.GOOGLE_MAPS_API_KEY = 'srv'
  expect(googleSolarServerKey()).toBe('sol')
  delete process.env.GOOGLE_SOLAR_API_KEY
  expect(googleSolarServerKey()).toBe('srv')
})
