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
    expect(src).not.toMatch(/background(?:Color|Image)?\s*:\s*['"`][^'"`]*(?:#[0-3][0-9a-fA-F]{2}(?:[0-3][0-9a-fA-F]{3})?\b|rgb)/)
    expect(src).not.toMatch(/drop-shadow\(/)
  })

  it('no light-gray text (gray 200-500) anywhere on the page', () => {
    expect(read('app/sisu/IncentivesClient.tsx')).not.toMatch(/(?<![\w-])(?:hover:)?text-(?:gray|slate|zinc)-(?:100|200|300|400|500)(?![\w-])/)
  })

  it('the page is light and the white wordmark is swapped for the dark one', () => {
    expect(read('app/sisu/page.tsx')).toContain('bg-surface-subtle')
    const client = read('app/sisu/IncentivesClient.tsx')
    expect(client).toContain('/brand/sisu-logo-dark.svg')
    expect(client).not.toContain('/brand/sisu-logo.svg')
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
})
