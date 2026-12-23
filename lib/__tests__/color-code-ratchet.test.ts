/**
 * Ratchet: a status or trade color is picked in lib/color-code.ts only. This counts lines that map a status word to a raw
 * color (`sold: 'bg-blue-100 …'`, `status === 'paid' ? 'text-green-700'`, a hex). The leftovers are listed in KNOWN
 * (docs/rules/known-redundancy.md KR-139); the list may only shrink.
 */
import { execFileSync } from 'child_process'
import { readFileSync } from 'fs'

const WORD = '(lead|quote_sent|sold|scheduled|in_progress|complete|completed|collected|paid|partially_paid|on_hold|cancelled|overdue|pending|declined|no_show|won|lost)'
const RAW = "(?:(?:bg|text|border)-(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\\d|#[0-9a-fA-F]{6})"
const RULE = new RegExp(`(\\b${WORD}['"]?\\s*:\\s*[{'"\`].*${RAW})|(===\\s*['"]${WORD}['"]\\s*\\)?\\s*(\\?|return)\\s*.*${RAW})`)

export function countLines(source: string): number {
  return source.split('\n').filter((l) => RULE.test(l)).length
}

function scan(): Record<string, number> {
  const files = execFileSync('git', ['ls-files', 'app', 'components', 'lib'], { encoding: 'utf8' })
    .split('\n')
    .filter((f) => /\.tsx?$/.test(f) && !/__tests__|test-helpers|dev-harness|^lib\/color-code\.ts$/.test(f))
  const out: Record<string, number> = {}
  for (const f of files) {
    const n = countLines(readFileSync(f, 'utf8'))
    if (n) out[f] = n
  }
  return out
}

const KNOWN: Record<string, number> = {
  'app/(canvass-app)/canvass/components/CanvassMap.tsx': 1,
  'app/admin/sisu/incentives/AdminIncentivesClient.tsx': 2,
  'app/opportunities/[id]/OpportunityView.tsx': 2,
  'components/canvass-territories/CanvassTerritoriesEditor.tsx': 1,
  'components/quotes/QuoteClient.tsx': 2,
}

describe('color coding ratchet', () => {
  it('the rule catches the old shapes and leaves the shared ones alone', () => {
    expect(countLines("  sold: 'bg-blue-100 text-blue-700',")).toBe(1)
    expect(countLines("if (status === 'complete') return 'bg-green-100'")).toBe(1)
    expect(countLines("  paid: '#22c55e',")).toBe(1)
    expect(countLines("  sold: statusClass('sold').pill,")).toBe(0)
  })

  it('no new hard-coded status color', () => {
    const found = scan()
    const grew = Object.entries(found).filter(([f, n]) => n > (KNOWN[f] ?? 0))
    expect(grew).toEqual([])
    // Shrink the list when you clean a file.
    expect(Object.entries(KNOWN).filter(([f, n]) => (found[f] ?? 0) < n)).toEqual([])
  })
})
