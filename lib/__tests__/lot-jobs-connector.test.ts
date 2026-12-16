/** @jest-environment node */
/**
 * AI connector make_lot_jobs: with no lot numbers it takes every lot with no job yet. Lots that already have a job are dropped
 * BEFORE the 50-lot cap (otherwise lots past the cap could never be reached), and the pick is ordered so prepare and apply agree.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: jest.fn(async () => true) }))
jest.mock('@/lib/effective-permissions', () => ({ resolveEffectivePermissionNames: jest.fn(async () => ({ fullAccess: true, permissionNames: new Set() })) }))
jest.mock('@/lib/threads/viewer', () => ({ resolveThreadViewer: jest.fn(async () => ({ ownerLike: true, setterLike: false, insideSales: false, pricingBarred: false })) }))
jest.mock('@/lib/job-trades-db', () => ({ addManualTrade: jest.fn(async () => ({ trade: {} })) }))

import { makeLotJobsTool } from '@/lib/ai-connector/tools/writes'

const ORG = 'org-a'
const ids = Array.from({ length: 80 }, (_, i) => `p${String(i + 1).padStart(2, '0')}`)

function setup() {
  return createFakeDb({
    org_trades: [{ org_id: ORG, slug: 'sod', label: 'Sod', sort: 10, active: true }],
    customers: [{ id: 'b1', org_id: ORG, name: 'Builder' }],
    // Stored in lot order: capping before dropping the lots with jobs would pick lots 1-50 and make nothing.
    properties: ids.map((id, i) => ({ id, org_id: ORG, customer_id: 'b1', community: 'Oak Ridge', lot: String(i + 1), address_text: `${i + 1} Oak Ridge Dr`, lat: null, lng: null, active: true })),
    // Lots 1-50 already have a job.
    production_jobs: ids.slice(0, 50).map((id, i) => ({ id: `j${i}`, org_id: ORG, property_id: id, status: 'sold', cancelled_at: null })),
  })
}

it('80 lots, the first 50 with jobs: prepare shows the other 30 and apply makes exactly those', async () => {
  const db = setup()
  const ctx = { admin: db.client, orgId: ORG, userId: 'u1', profile: { id: 'u1', org_id: ORG, role: 'admin', custom_role_id: null } } as never
  const args = { customer_id: 'b1', development: 'Oak Ridge', work_types: ['sod'] }
  const preview = await makeLotJobsTool.write.prepare(ctx, args)
  expect(preview.lines.find((l) => l.label === 'Jobs to make')!.value).toMatch(/^30: Lot 51, Lot 52/)
  expect(preview.warnings?.some((w) => w.includes('Only the first'))).toBe(false)
  const again = await makeLotJobsTool.write.prepare(ctx, args)
  expect(again).toEqual(preview) // stable between prepare and approve
  const out = await makeLotJobsTool.write.apply(ctx, args, 'change-1')
  expect(out.summary).toMatch(/^30 jobs made/)
  const made = (db.tables.production_jobs as Array<{ property_id: string }>).slice(50).map((j) => j.property_id).sort()
  expect(made).toEqual(ids.slice(50))
})
