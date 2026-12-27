/** @jest-environment node */
/**
 * /sisu is light with dark text (2026-12-15: it shipped as a dark-navy page; the period box looked empty because
 * app/globals.css forces dark text on every <select>, and the white wordmark vanished on a light page).
 */
import fs from 'node:fs'
import path from 'node:path'

const read = (f: string) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')
const FILES = ['app/sisu/IncentivesClient.tsx', 'app/sisu/loading.tsx', 'app/sisu/page.tsx']
const DARK_PAIR = /(?<![\w-])(?:bg|from|to|via)-(?:gray|slate|zinc|neutral|stone)-(?:8|9)\d0(?:\/\d+)?(?![\w-])/

describe('/sisu readability', () => {
  it.each(FILES)('%s has no dark page surface and no dark: variants', (f) => {
    const src = read(f)
    expect(src).not.toMatch(DARK_PAIR)
    expect(src).not.toMatch(/(?<![\w-])dark:/)
    expect(src).not.toMatch(/color-scheme|prefers-color-scheme/)
  })

  it.each(FILES)('%s has no inline dark hex or gradient background and no glow filters', (f) => {
    const src = read(f)
    expect(src).not.toMatch(/background(?:Color|Image)?\s*:\s*['"`][^'"`]*(?:#[0-3][0-9a-fA-F]{5}\b|#[0-3][0-9a-fA-F]{2}\b|rgb)/)
    expect(src).not.toMatch(/drop-shadow\(/)
  })

  it('stat chip numbers never break mid-number (whitespace-nowrap), labels may wrap', () => {
    const client = read('app/sisu/IncentivesClient.tsx')
    expect(client).toMatch(/className="[^"]*whitespace-nowrap[^"]*tabular-nums[^"]*">\{typeof value === 'number' \? <CountTo value=\{value\} \/> : value\}/)
    expect(client).toMatch(/className="[^"]*break-words[^"]*">\{label\}/)
    expect(client).not.toMatch(/break-words[^"]*">\{value\}/)
  })

  it('no light-gray text (gray 200-500) anywhere on the page', () => {
    expect(read('app/sisu/IncentivesClient.tsx')).not.toMatch(/(?<![\w-])(?:hover:)?text-(?:gray|slate|zinc)-(?:100|200|300|400|500)(?![\w-])/)
  })

  it('the page is light and the white wordmark is swapped for the dark one', () => {
    expect(read('app/sisu/page.tsx')).toContain('bg-surface-subtle')
    const client = read('app/sisu/IncentivesClient.tsx')
    expect(client).toContain('/brand/sisu-logo-dark.svg')
    // Dark mode shows the white mark; globals.css picks one of the two, so light never shows white on white.
    expect(client).toContain('sisu-logo.svg" alt="Sisu" width={116} height={60} className="sisu-mark-on-dark')
    expect(read('app/globals.css')).toContain('.sisu-mark-on-dark { display: none; }')
    expect(read('public/brand/sisu-logo-dark.svg')).not.toMatch(/#fff/i)
  })

  it('the period picker has dark text on a white fill (globals.css forces dark text on every select)', () => {
    const client = read('app/sisu/IncentivesClient.tsx')
    const m = client.match(/const controlClass =\s*\n?\s*'([^']*)'/)
    expect(m).not.toBeNull()
    expect(m![1]).toMatch(/(?<![\w-])bg-white(?![\w-])/)
    expect(m![1]).toMatch(/(?<![\w-])text-ink(?![\w-])/)
    expect(m![1]).not.toMatch(/text-white/)
    expect(read('app/globals.css')).toMatch(/select\s*\{[^}]*color:\s*#111827\s*!important/)
  })

  describe('the sweep INLINE_DARK_BG guard, tested on the exact bug strings', () => {
    const src = read('scripts/contrast-sweep.mjs')
    const m = src.match(/const INLINE_DARK_BG = \/(.*)\/\n/)
    const re = new RegExp(m![1])
    it('matches the old hero gradient and other 6-digit / 3-digit dark hex backgrounds', () => {
      expect(re.test(`background: 'linear-gradient(135deg, #1a1040 0%, #0f172a 60%, #0c1a2e 100%)',`)).toBe(true)
      expect(re.test(`style={{ background: '#1a365d' }}`)).toBe(true)
      expect(re.test(`style={{ backgroundColor: "#0F1012" }}`)).toBe(true)
      expect(re.test(`style={{ background: '#111' }}`)).toBe(true)
    })
    it('does not match light colours', () => {
      expect(re.test(`style={{ background: '#f8fafc' }}`)).toBe(false)
      expect(re.test(`style={{ background: 'linear-gradient(#ffffff, #eef2ff)' }}`)).toBe(false)
    })
  })
})
