import { readFileSync } from 'fs'
import { join } from 'path'

// Deal and visit pages use the shared history-aware BackLink, never a hand-built "← Back" link.
const FILES = [
  'app/opportunities/[id]/OpportunityView.tsx',
  'app/appointments/close-feedback/page.tsx',
  'app/appointments/feedback/page.tsx',
]

describe('deal / visit page back links', () => {
  it.each(FILES)('%s uses BackLink', (f) => {
    const src = readFileSync(join(process.cwd(), f), 'utf8')
    expect(src).toContain("from '@/components/BackLink'")
    expect(src).toContain('<BackLink')
    expect(src).not.toMatch(/<Link[^>]*>\s*(\{[^}]*\}|←)[^<]*Back/)
    expect(src).not.toContain('← Back to Opportunities')
    expect(src).not.toContain('← Back to opportunity')
  })
})
