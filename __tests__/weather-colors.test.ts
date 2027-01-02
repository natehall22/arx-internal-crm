/** @jest-environment node */
// Weather colors (app/globals.css): ink text and every icon color stay readable on both ends of the card's sky, light and dark.
import { readFileSync } from 'fs'
import { join } from 'path'

import { markFor } from '@/components/weather/WeatherBits'

const css = readFileSync(join(process.cwd(), 'app/globals.css'), 'utf8')
const table = (selector: string) => {
  const at = css.indexOf(`${selector} {\n  --wx-`)
  return Object.fromEntries(Array.from(css.slice(at, css.indexOf('}', at)).matchAll(/--wx-([a-z-]+): (#[0-9a-f]{6});/g), (m) => [m[1], m[2]]))
}
const lum = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i], 0)
const ratio = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05)

describe.each([
  ['light', table(':root'), '#2c2c2a'],
  ['dark', table(':root[data-theme="dark"]:not(:has([data-light-only], .crew-skin))'), '#e8e8e3'],
])('%s sky', (_name, t, ink) => {
  const skies = ['clear-top', 'clear-bottom', 'wet-top', 'wet-bottom']
  it.each(skies)('%s carries text and icons', (sky) => {
    expect(ratio(ink, t[sky])).toBeGreaterThanOrEqual(7)
    for (const icon of ['sun', 'cloud', 'rain', 'wind', 'storm', 'snow']) expect([icon, ratio(t[icon], t[sky]) >= 3]).toEqual([icon, true])
  })
})

describe('markFor', () => {
  const day = (icon: 'sun' | 'rain' | null, wind: boolean) => ({ forecast: { icon } as never, warnings: (wind ? [{ key: 'wind' }] : []) as never })
  it('shows wind on a windy dry day, keeps rain, and reads an unbooked windy day', () => {
    expect(markFor(day('sun', true))).toBe('wind')
    expect(markFor(day('rain', true))).toBe('rain')
    expect(markFor(day('sun', false))).toBe('sun')
    expect(markFor({ ...day('sun', false), over: { word: 'Wind', short: '' } })).toBe('wind')
  })
})
