/** @jest-environment node */
/** Safari before 16.4 (the iPhone app still targets iOS 15) fails to load a whole file that holds a regex lookbehind. */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === '__tests__' ? [] : files(join(dir, e.name))) : /\.(tsx?|jsx?|mjs)$/.test(e.name) ? [join(dir, e.name)] : []))

it('no file in app/, components/ or lib/ uses a regex lookbehind', () => {
  const bad = ['app', 'components', 'lib'].flatMap((d) => files(join(process.cwd(), d))).filter((f) => /\(\?<[=!]/.test(readFileSync(f, 'utf8')))
  expect(bad).toEqual([])
})
