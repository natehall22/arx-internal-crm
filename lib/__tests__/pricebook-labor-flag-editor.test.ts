import { readFileSync } from 'fs'
import { join } from 'path'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

describe('price book item editor: Labor checkbox', () => {
  const page = read('app/admin/pricing/PriceBookPanel.tsx')
  const route = read('app/api/admin/proposals/route.ts')

  it('the editor has a Labor checkbox with a 44px tap target and dark text, loaded from and saved with the item', () => {
    expect(page).toContain('Labor (not shown on crew sheets)')
    const block = page.slice(page.indexOf('data-testid="is-labor"') - 600, page.indexOf('data-testid="is-labor"') + 700)
    expect(block).toContain('min-h-[44px]')
    expect(block).toContain('text-ink')
    expect(block).not.toMatch(/text-gray-[1-6]00/)
    expect(page).toContain('is_labor: (adder as any).is_labor === true')
    expect(page).toContain('is_labor: false,')
    // The form is spread into the save body, so the flag is sent.
    expect(page).toContain('...adderFields,')
  })

  it('create and edit write is_labor only when the editor sent a boolean, behind the existing settings gate', () => {
    expect((read('lib/pricebook-item-save.ts').match(/typeof data\.is_labor === 'boolean' \? \{ is_labor: data\.is_labor \}/g) ?? []).length).toBe(2)
    expect((route.match(/canEditProposalSettings\(profile\.role\)/g) ?? []).length).toBeGreaterThanOrEqual(2)
  })
})
