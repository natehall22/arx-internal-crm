import { readdirSync, readFileSync } from 'fs'
import { join } from 'path'

/** iPhones before iOS 16.4 cannot read a regex lookbehind, and the whole page's script fails. Server files are held to it too: any may be imported by a screen. */
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === '__tests__' || e.name === 'node_modules' ? [] : files(join(dir, e.name))) : /\.(tsx?|jsx?)$/.test(e.name) ? [join(dir, e.name)] : []))

it('no app code uses a regex lookbehind', () => {
  const bad = ['app', 'components', 'hooks', 'lib', 'public'].flatMap((d) => files(join(process.cwd(), d))).filter((f) => /\(\?<[=!]/.test(readFileSync(f, 'utf8')))
  expect(bad).toEqual([])
})
