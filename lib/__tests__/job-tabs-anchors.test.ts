/**
 * Every deep link into the job page (`/ops/jobs/<id>#anchor`, `jobHref(id, 'anchor')`) must open the tab that holds the
 * anchor. Since the tabbed page is the only job page, an anchor the page does not map lands on whatever tab the
 * default pick chose and scrolls to a hidden block (the #job-trades links from the board did exactly that).
 */
import { readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'

import { JOB_ANCHOR_TABS, jobTabForAnchor } from '@/lib/job-tabs'

const ROOT = process.cwd()
const SCAN = ['app', 'components', 'lib', 'hooks']

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (name === '__tests__' || name === 'node_modules' || name === 'test-helpers') continue
    if (statSync(p).isDirectory()) files(p, out)
    else if (/\.(ts|tsx)$/.test(name)) out.push(p)
  }
  return out
}

function producedAnchors(): Array<{ file: string; anchor: string }> {
  const found: Array<{ file: string; anchor: string }> = []
  for (const f of SCAN.flatMap((d) => files(join(ROOT, d)))) {
    const src = readFileSync(f, 'utf8')
    for (const m of Array.from(src.matchAll(/\/ops\/jobs\/\$\{[^}]+\}#([A-Za-z0-9_-]+)/g))) found.push({ file: f, anchor: m[1] })
    for (const m of Array.from(src.matchAll(/jobHref\([^,()]+,\s*'([A-Za-z0-9_-]+)'\)/g))) found.push({ file: f, anchor: m[1] })
  }
  return found
}

describe('job page deep links', () => {
  it('finds the known producers (the scan itself works)', () => {
    const anchors = new Set(producedAnchors().map((a) => a.anchor))
    for (const a of ['job-trades', 'materials-section', 'payments-section', 'payroll-attribution-section', 'job-files-workspace-section', 'completion-certificate-tools']) {
      expect(anchors).toContain(a)
    }
  })

  it('every anchor a link points at maps to a tab', () => {
    const unmapped = producedAnchors().filter((a) => !(a.anchor in JOB_ANCHOR_TABS)).map((a) => `${a.file.replace(ROOT + '/', '')}: #${a.anchor}`)
    expect(unmapped).toEqual([])
  })

  it('the map agrees with the page: an anchor whose block is in JobDetailClient sits in a block marked with the same tab', () => {
    const page = readFileSync(join(ROOT, 'app/ops/jobs/[id]/JobDetailClient.tsx'), 'utf8')
    for (const [anchor, tab] of Object.entries(JOB_ANCHOR_TABS)) {
      const line = page.split('\n').find((l) => l.includes(`id="${anchor}"`))
      if (!line) continue // the id lives inside a card component; its wrapper block carries the tab
      expect(`${anchor}: ${line.match(/(?:data-job-tab| tab)="(\w+)"/)?.[1]}`).toBe(`${anchor}: ${tab}`)
    }
  })

  it('jobTabForAnchor: listed anchor wins, else the containing block, else nothing', () => {
    expect(jobTabForAnchor('#job-trades')).toBe('crews')
    expect(jobTabForAnchor('#job-trades', 'money')).toBe('crews')
    expect(jobTabForAnchor('#something-new', 'files')).toBe('files')
    expect(jobTabForAnchor('#something-new', 'nope')).toBeNull()
    expect(jobTabForAnchor('#something-new')).toBeNull()
    expect(jobTabForAnchor('#')).toBeNull()
    expect(jobTabForAnchor('#constructor')).toBeNull()
  })
})
