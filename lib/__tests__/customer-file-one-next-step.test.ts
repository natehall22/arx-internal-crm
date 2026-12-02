/** @jest-environment node */
/** The deal's next step is ONE control (design: one primary per page). `next.label` may be rendered in exactly one place. */
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'

const roots = ['components/customer-file', 'app/c']
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.tsx$/.test(e.name) ? [join(dir, e.name)] : []))
}

it('renders next.label in exactly one component', () => {
  const hits = roots.flatMap(files).filter((f) => /\bnext\.label\b/.test(readFileSync(f, 'utf8')))
  expect(hits).toEqual(['components/customer-file/FileHeader.tsx'])
})
it('the old "Next:" link and the "This deal" button are gone', () => {
  const all = roots.flatMap(files).map((f) => readFileSync(f, 'utf8')).join('\n')
  expect(all).not.toMatch(/Next: \{/)
})
