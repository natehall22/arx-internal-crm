/** @jest-environment node */
/**
 * A builder saved from "+ New customer" has no deal. Its file (/c/<id>, no deal to redirect to) must still put "Add lots" first
 * (the same BuilderActions the deal page uses), with the Developments & lots card leading. Real case: D.R. Horton in Precision, 0 deals, 13 lots.
 */
import React from 'react'

import { builderStateFrom } from '@/lib/builder-customer'

const category = jest.fn()
const pickDeal = jest.fn()

jest.mock('next/navigation', () => ({ redirect: jest.fn() }))
jest.mock('@/lib/auth', () => ({ requireAuth: async () => ({ profile: { id: 'u', org_id: 'o', role: 'admin', custom_role_id: null } }) }))
jest.mock('@/lib/customer-file/load', () => ({ pickDefaultDeal: (...a: unknown[]) => pickDeal(...a) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))
jest.mock('@/lib/supabase/org-db', () => ({ orgDb: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: 'c1', name: 'D.R. Horton', phone: null, email: null, address_text: null } }) }) }) }) }) }))
jest.mock('@/lib/threads/viewer', () => ({ resolveThreadViewer: async () => ({ userId: 'u', orgId: 'o', ownerLike: true, jobBoard: true, managerLike: false, pricingBarred: false, setterLike: false }) }))
jest.mock('@/lib/finance-access', () => ({ callerCanAccessJobBilling: async () => true }))
jest.mock('@/lib/org-profile', () => ({ loadOrgProfile: async () => ({ terms: { proposal: 'Quote' } }) }))
jest.mock('@/lib/effective-permissions', () => ({ resolveEffectivePermissionNames: async () => ({ fullAccess: true, permissionNames: new Set() }) }))
jest.mock('@/lib/jobber-import/db', () => ({ loadJobberHistory: async () => [] }))
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: async () => true }))
jest.mock('@/lib/customer-file/customer-extras', () => ({
  loadCustomerExtrasOnce: async () => ({
    access: { customerId: 'c1', read: true, edit: true, accessNotes: true, documents: true, editDocuments: true },
    properties: Array.from({ length: 13 }, (_, i) => ({ id: `p${i}`, community: 'Oak Ridge' })),
    lots: { developments: ['Oak Ridge'], trades: [], canCreateJobs: true, agreements: {}, canSendAgreement: true, canOpenBoard: true },
  }),
}))
jest.mock('@/components/Nav', () => ({ __esModule: true, default: function Nav() { return null } }))
jest.mock('@/components/jobber-import/JobberHistoryCard', () => ({ __esModule: true, default: function JobberHistoryCard() { return null } }))
jest.mock('@/components/customer-file/CustomerRecords', () => ({
  CustomerDocuments: function CustomerDocuments() { return null },
  CustomerRecords: function CustomerRecords() { return null },
  HeaderAddActions: function HeaderAddActions() { return null },
}))
jest.mock('@/components/customer-file/BuilderActions', () => ({ __esModule: true, default: function BuilderActions() { return null } }))
jest.mock('@/lib/categories', () => ({ categoryLabel: (v: string) => (v === 'new_build' ? 'Builder' : 'Residential') }))
jest.mock('@/components/customer-file/CustomerCards', () => ({
  __esModule: true,
  default: function CustomerCards() { return null },
  loadCategoryState: async () => category(),
}))
jest.mock('@/lib/customer-file/abilities', () => ({ mayStartDeal: jest.requireActual('@/lib/customer-file/may-start-deal').mayStartDeal }))

import CustomerFileIndex from '@/app/c/[customerId]/page'

function walk(node: unknown, out: Array<{ name: string; props: Record<string, unknown> }> = []) {
  if (Array.isArray(node)) node.forEach((n) => walk(n, out))
  else if (React.isValidElement(node)) {
    const t = node.type as { name?: string } | string
    if (typeof t !== 'string') out.push({ name: t.name || '', props: node.props as Record<string, unknown> })
    walk((node.props as { children?: unknown }).children, out)
  }
  return out
}

beforeEach(() => {
  pickDeal.mockResolvedValue(null)
  category.mockReturnValue({ value: 'new_build', list: [] })
})

describe('the no-deal builder page', () => {
  it('has no separate builder section: the lots card leads and carries the chip, so Add lots shows exactly once (in the card header)', async () => {
    const tree = await CustomerFileIndex({ params: { customerId: 'c1' } })
    const found = walk(tree)
    expect(found.some((f) => f.name === 'BuilderActions')).toBe(false)
    const labelled = (n: unknown): boolean => Array.isArray(n) ? n.some(labelled) : React.isValidElement(n) ? (n.props as { 'aria-label'?: string })['aria-label'] === 'Builder' || labelled((n.props as { children?: unknown }).children) : false
    expect(labelled(tree)).toBe(false)
    const records = found.filter((f) => f.name === 'CustomerRecords')
    expect(records).toHaveLength(1)
    expect(records[0].props.builder).toBe(true)
    expect(records[0].props.builderChip).toBe('Builder')
    expect(records[0].props.hideAddLots).toBeUndefined()
    expect(found.some((f) => f.name === 'CustomerCards')).toBe(true)
  })
  it('a residential customer with no deal does not get the builder row', async () => {
    category.mockReturnValue({ value: 'residential', list: [] })
    const found = walk(await CustomerFileIndex({ params: { customerId: 'c1' } }))
    expect(found.every((f) => f.props.builder !== true)).toBe(true)
  })
  it('the builder state for 13 lots and no deal is the lots path (not "no deal to show")', () => {
    const s = builderStateFrom({ customerId: 'c1', category: 'new_build', projectTools: true, extras: { properties: Array.from({ length: 13 }, () => ({ community: 'Oak Ridge' })), lots: { developments: ['Oak Ridge'], trades: [], canCreateJobs: true, agreements: {}, canSendAgreement: true } } as never })
    expect(s?.progressLine).toBe('13 lots in 1 development')
  })
})
