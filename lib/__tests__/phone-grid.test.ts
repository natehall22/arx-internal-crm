import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

/**
 * A grid that only names its columns from a wider screen up has one "as wide as its content" column on a phone: a single
 * no-wrap line then pushes every card past the edge of the screen (Inside Sales, 2026-12-27). `grid-cols-1` keeps it in.
 */
const WIDE = /^(sm|md|lg|xl|2xl):grid-cols-/
const NAMED = ['grid-cols-', 'max-sm:grid-cols', '[grid-template', 'auto-cols', 'grid-flow', 'min-[']
// The public home page and the trial page, laid out by hand.
const SKIP = ['app/page.tsx', 'app/trial/page.tsx', 'components/landing/']

it('every grid names its phone columns', () => {
  const files = execFileSync('git', ['ls-files', 'app', 'components'], { encoding: 'utf8' }).split('\n').filter((f) => f.endsWith('.tsx') && !SKIP.some((s) => f.startsWith(s)))
  const bad: string[] = []
  for (const file of files) {
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      for (const [, , text] of Array.from(line.matchAll(/(["'`])([^"'`]*\bgrid\b[^"'`]*)\1/g))) {
        const words = text.split(/\s+/)
        if (words.includes('grid') && words.some((w) => WIDE.test(w)) && !words.some((w) => NAMED.some((n) => w.startsWith(n)))) bad.push(`${file}:${i + 1}`)
      }
    })
  }
  expect(bad).toEqual([])
})
