/** @jest-environment node */
import { spawnSync } from 'node:child_process'
import path from 'node:path'

// Light-gray text on light surfaces comes back every time a builder copies an old class list. This fails with the file list;
// fix with `node scripts/contrast-sweep.mjs` (it is idempotent and skips dark surfaces, disabled states, icons and PDFs).
test('no light-gray text classes left on light surfaces', () => {
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'contrast-sweep.mjs'), '--check'], { encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`${r.stderr}${r.stdout}`)
}, 60_000)

// The brand (olive) scale, measured from tailwind.config.ts: which tones may carry white text / sit as text on white.
import config from '../tailwind.config'

const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}
const brand = (config.theme?.extend?.colors as { brand: Record<string, string> }).brand

describe('brand tones (olive)', () => {
  it.each(['700', '800', '900'])('brand-%s carries white text and is readable as text on white (AA 4.5:1)', (k) => {
    expect(ratio(brand[k], '#ffffff')).toBeGreaterThanOrEqual(4.5)
  })
  it.each(['500', '600'])('brand-%s fails AA on white, so the sweep bans it as text and as a white-text fill', (k) => {
    expect(ratio(brand[k], '#ffffff')).toBeLessThan(4.5)
  })
  it('light text on a brand-700 fill: brand-100 passes, brand-200 does not', () => {
    expect(ratio(brand['100'], brand['700'])).toBeGreaterThanOrEqual(4.5)
    expect(ratio(brand['200'], brand['700'])).toBeLessThan(4.5)
  })
})
