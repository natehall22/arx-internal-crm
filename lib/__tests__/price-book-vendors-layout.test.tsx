/** @jest-environment jsdom */
import { readFileSync } from 'fs'
import { join } from 'path'
import { render } from '@testing-library/react'

import PriceBookTabs from '@/components/admin/PriceBookTabs'
import { canEditProposalSettings, canViewProposalSettings } from '@/lib/price-list-access'

const read = (p: string) => readFileSync(join(__dirname, '..', '..', p), 'utf8')

describe('Price book tabs (one Settings entry, two existing screens)', () => {
  beforeEach(() => {
    global.fetch = jest.fn(() => new Promise(() => {})) as never // the tabs read the company's words; the refresh never answers here
  })
  it('admin / operations see both tabs, the active one marked', () => {
    const { container } = render(<PriceBookTabs active="prices" showServicePrices />)
    const links = Array.from(container.querySelectorAll('a'))
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/admin/proposals', '/admin/pricing'])
    expect(links.map((a) => a.getAttribute('aria-current'))).toEqual([null, 'page'])
  })
  it('a manager who cannot open Service types & prices sees no tab bar at all', () => {
    const { container } = render(<PriceBookTabs active="items" showServicePrices={false} />)
    expect(container.querySelector('a')).toBeNull()
  })
  it('both screens render the bar, and the proposals page gates it with the one price-list role rule', () => {
    expect(read('app/admin/pricing/page.tsx')).toContain('<PriceBookTabs active="prices"')
    expect(read('app/admin/proposals/page.tsx')).toContain('<PriceBookTabs active="items" showServicePrices={canEditPriceLists(myRole)} />')
    expect(read('app/admin/pricing/page.tsx')).not.toContain('Manage Add-ons')
  })
  it('price book items have ONE write API: /api/admin/pricing only makes and edits price lists', () => {
    const route = read('app/api/admin/pricing/route.ts')
    expect(route).not.toContain("type === 'item'")
    expect(route).not.toContain("from('pricebook_items')\n        .insert")
    expect(route).not.toContain('PRICEBOOK_ITEM_EDITABLE')
  })
  it('the Proposals & add-ons page and its API share ONE role rule (operations reads, never writes)', () => {
    expect(canViewProposalSettings('operations')).toBe(true)
    expect(canEditProposalSettings('operations')).toBe(false)
    for (const r of ['admin', 'regional_manager', 'sales_manager']) expect([r, canEditProposalSettings(r)]).toEqual([r, true])
    expect(canEditProposalSettings('sales_rep')).toBe(false)
    const api = read('app/api/admin/proposals/route.ts')
    expect(api).not.toMatch(/\['admin', 'regional_manager'/)
    expect(api.match(/canEditProposalSettings\(profile\.role\)/g)).toHaveLength(3)
    const page = read('app/admin/proposals/page.tsx')
    expect(page).toContain('const canWrite = canEditProposalSettings(myRole)')
    expect(page.match(/canWrite &&/g)!.length).toBeGreaterThanOrEqual(4)
    expect(page).toContain('disabled={!canWrite}')
  })
})

describe('Vendors naming', () => {
  it('personal Settings has no Suppliers tab; company Settings and the page say Vendors', () => {
    const page = read('app/settings/page.tsx')
    expect(page).not.toMatch(/'suppliers'/)
    expect(page).not.toContain('/admin/suppliers')
    expect(read('app/admin/suppliers/page.tsx')).not.toContain('title="Suppliers"')
    expect(read('app/admin/suppliers/SuppliersClient.tsx')).toContain('title="Vendors"')
  })
  it('no error text points people at "Settings → Suppliers", and the .replace patch is gone', () => {
    for (const f of ['lib/purchase-orders-db.ts', 'lib/material-sourcing.ts', 'lib/suppliers/send-order.ts']) {
      expect(read(f)).not.toContain('Settings → Suppliers')
      expect(read(f)).not.toContain(".replace('Settings →")
    }
  })
})

describe('Billing (hourly) card placement', () => {
  const view = read('app/ops/jobs/[id]/JobView.tsx')
  const client = read('app/ops/jobs/[id]/JobDetailClient.tsx')
  it('is no longer in the details slot above every tab', () => {
    const slotBlock = view.slice(view.indexOf('let detailsSlot'), view.indexOf('const billingSlot'))
    expect(slotBlock).not.toContain('JobHourlyCard')
  })
  it('is handed down only with the company switch AND the hourly module\'s own viewJob rule', () => {
    expect(view).toContain('orgProfile.features.hourlyBilling && (await resolveHourlyAccess(admin, profile)).viewJob ? <JobHourlyCard')
    expect(view).toContain('billingSlot={billingSlot}')
  })
  it('renders inside the Money tab, hidden on the other tabs, before Payments', () => {
    const at = client.indexOf('id="billing-setup-section"')
    expect(client).toContain('MONEY TAB')
    expect(at).toBeGreaterThan(client.indexOf('MONEY TAB'))
    expect(at).toBeLessThan(client.indexOf('id="payments-section"'))
    const panel = client.indexOf('<JobPanel tab="money"')
    expect(at).toBeGreaterThan(panel)
    expect(at).toBeLessThan(client.indexOf('</JobPanel>', panel))
    // the overview slot renders only detailsSlot (once, beside the sections)
    expect(client.match(/\{detailsSlot\}/g)).toHaveLength(1)
  })
})
