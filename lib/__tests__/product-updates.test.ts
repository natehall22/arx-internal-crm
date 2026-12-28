/**
 * What's new: each person sees only the updates whose page they can open (role, permission, company switch), through the app's
 * real readers over an in-memory database; every entry is complete and links to a real page.
 *
 * @jest-environment node
 */
import { existsSync, readdirSync } from 'fs'
import { join } from 'path'

import { NEW_BUILD_CATEGORY } from '@/lib/builder-customer'
import { isNewer, PRODUCT_UPDATES, tabHref, updatesFor, updatesOnTab, updateTabFrom, type UpdatesViewer } from '@/lib/product-updates'
import { loadProductUpdates } from '@/lib/product-updates-server'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = 'org-1'
const ON = { quoteApproval: true, servicePlans: true, canvassing: true }

async function idsFor(role: string, features: Record<string, boolean> = ON, extra: Record<string, unknown[]> = {}) {
  const { client: db } = createFakeDb({ orgs: [{ id: ORG, settings: { features }, plan_entitlements: null }], ...extra } as never)
  const profile = { id: 'u1', org_id: ORG, role, active: true }
  return (await loadProductUpdates(db as never, 'u1', profile as never)).map((u) => u.id)
}

const MONEY = ['profit-by-builder', 'pay-at-a-glance']

describe('who sees which update', () => {
  it('an owner sees the office updates', async () => {
    const ids = await idsFor('admin')
    expect(ids).toEqual(expect.arrayContaining(['schedule-clearer', 'quote-builder', 'customer-file', 'schedule-drag', 'team-directory', 'pin-follow-up', 'today-short', 'weather-schedule']))
  })

  it.each(['setter', 'canvasser', 'inside_sales', 'field_tech'])('%s never sees profit, pay, quote or job board updates', async (role) => {
    const ids = await idsFor(role)
    for (const id of [...MONEY, 'quote-builder', 'schedule-clearer', 'schedule-drag', 'weather-schedule']) expect(ids).not.toContain(id)
    expect(ids).toContain('team-directory')
  })

  it('a permission decides: a closer has no job board, so no schedule cards', async () => {
    const ids = await idsFor('sales_rep')
    for (const id of ['schedule-clearer', 'schedule-drag', 'weather-schedule']) expect(ids).not.toContain(id)
  })

  it('a company without a feature never sees its update', async () => {
    const off = await idsFor('admin', { quoteApproval: false, canvassing: false, servicePlans: false })
    for (const id of ['quote-builder', 'pin-follow-up', 'crew-day-offline']) expect(off).not.toContain(id)
  })

  it('a subcontractor login sees none', async () => {
    expect(await idsFor('sub')).toEqual([])
  })

  it('the reports download card needs report access with export', async () => {
    expect(await idsFor('admin')).toContain('reports-layout')
    expect(await idsFor('setter')).not.toContain('reports-layout')
  })

  it('Profit by builder needs builder accounts and company financials', async () => {
    const builders = { customers: [{ id: 'c1', org_id: ORG, category: NEW_BUILD_CATEGORY }] }
    expect(await idsFor('admin')).not.toContain('profit-by-builder')
    expect(await idsFor('admin', ON, builders)).toContain('profit-by-builder')
    // An owner's OFF switch on financials takes the card away.
    expect(await idsFor('admin', ON, { ...builders, permission_denials: [{ user_id: 'u1', permission_name: 'reports:financials' }] })).not.toContain('profit-by-builder')
    expect(await idsFor('setter', ON, builders)).not.toContain('profit-by-builder')
  })

  it('a crew lead gets the crew day card, and is not sent to a Today they are redirected from', async () => {
    const crew = { crew_members: [{ org_id: ORG, user_id: 'u1', sub_id: 's1', is_lead: true }], sub_contractors: [{ id: 's1', org_id: ORG, active: true }] }
    const ids = await idsFor('field_tech', ON, crew)
    expect(ids).toContain('crew-day-offline')
    expect(ids).not.toContain('today-short')
    for (const id of MONEY) expect(ids).not.toContain(id)
    expect(await idsFor('field_tech')).not.toContain('crew-day-offline')
  })

  it('a crew lead never sees money news, even with a role that is not a field role', () => {
    const viewer: UpdatesViewer = {
      pages: new Set(['/reports', '/my-pay']), fieldRole: false, crewOnly: true, opensToday: false, leadsCrew: true,
      canEditJobs: false, customerRecords: false, newQuote: false, reports: new Set(['profit-by-builder']), canExport: false,
    }
    expect(updatesFor(viewer).map((u) => u.id)).not.toContain('profit-by-builder')
    expect(updatesFor(viewer).map((u) => u.id)).not.toContain('pay-at-a-glance')
    expect(updatesFor({ ...viewer, crewOnly: false }).map((u) => u.id)).toContain('pay-at-a-glance')
  })
})

describe('the list', () => {
  const pageFor = (href: string) => {
    const path = href.split('?')[0]
    const roots = [join(process.cwd(), 'app'), ...readdirSync(join(process.cwd(), 'app')).filter((d) => d.startsWith('(')).map((d) => join(process.cwd(), 'app', d))]
    return roots.some((r) => existsSync(join(r, path, 'page.tsx')))
  }

  it('every entry is complete, unique, dated no later than today and links to a real page', () => {
    const today = new Date().toISOString().slice(0, 10)
    expect(new Set(PRODUCT_UPDATES.map((u) => u.id)).size).toBe(PRODUCT_UPDATES.length)
    for (const u of PRODUCT_UPDATES) {
      expect([u.id, /^\d{4}-\d{2}-\d{2}$/.test(u.date) && u.date <= today]).toEqual([u.id, true])
      for (const text of [u.headline, u.sentence, u.linkLabel, u.picture.title]) expect(text.trim().length).toBeGreaterThan(2)
      expect([u.href, pageFor(u.href)]).toEqual([u.href, true])
      expect(`${u.headline} ${u.sentence}`).not.toMatch(/\bAI\b|ARX Roofing/i)
    }
  })

  it('tabs filter by kind and live in the address', () => {
    expect(updateTabFrom('features')).toBe('features')
    expect(updateTabFrom('nope')).toBe('all')
    expect(tabHref('all')).toBe('/whats-new')
    expect(tabHref('improvements', true)).toBe('/whats-new?show=improvements&older=1')
    expect(updatesOnTab(PRODUCT_UPDATES, 'features').every((u) => u.kind === 'feature')).toBe(true)
    expect(updatesOnTab(PRODUCT_UPDATES, 'improvements').every((u) => u.kind === 'improvement')).toBe(true)
  })

  it('the menu dot shows only for something newer than the last visit', () => {
    expect(isNewer(null, null)).toBe(false)
    expect(isNewer('2026-12-28|a', null)).toBe(true)
    expect(isNewer('2026-12-28|a', '2026-12-28|a')).toBe(false)
    expect(isNewer('2026-12-28|b', '2026-12-28|a')).toBe(true)
    expect(isNewer('2026-12-27|a', '2026-12-28|b')).toBe(false)
  })
})
