import { darkRules } from '@/lib/theme-tokens'

// The "dark ink on a gold fill" rule must not reach a disabled primary button: its gray fill is dark in dark mode.
describe('disabled primary button in dark mode', () => {
  it('every primary-button rule for dark ink applies only while the button can be pressed', () => {
    const selectors = Object.keys((darkRules() as Record<string, object>)['@media screen']).join(', ').split(', ').filter((s) => s.includes('.look-btn-primary'))
    expect(selectors.length).toBeGreaterThan(0)
    for (const s of selectors) expect(s).toContain('.look-btn-primary:not(:disabled):not([aria-disabled="true"])')
  })
})
