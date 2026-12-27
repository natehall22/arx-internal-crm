/** @jest-environment node */
/** The single project page: who is sent what the customer has paid. */
import type { ReactElement } from 'react'

import { createFakeDb } from '@/lib/test-helpers/fake-db'

let who: Record<string, unknown>
let db: ReturnType<typeof createFakeDb>
const read: string[] = []
jest.mock('@/lib/auth', () => ({ requireAuth: async () => ({ profile: who, authUser: { id: who.id } }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))
jest.mock('@/lib/customer-file/redirects', () => ({ redirectProjectToFile: async () => undefined }))
jest.mock('@/components/Nav', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/ProjectFinancialSnapshot', () => ({ __esModule: true, default: function Snapshot() { return null } }))
jest.mock('@/components/change-orders/ChangeOrdersSection', () => ({ __esModule: true, default: function ChangeOrders() { return null } }))

import Page from '@/app/projects/[id]/page'

function find(node: unknown, name: string): Record<string, unknown> | null {
  if (Array.isArray(node)) { for (const n of node) { const hit = find(n, name); if (hit) return hit } return null }
  const el = node as ReactElement<{ children?: unknown }> | null
  if (!el || typeof el !== 'object' || !('props' in el)) return null
  if ((el.type as { name?: string })?.name === name) return el.props as Record<string, unknown>
  return find(el.props.children, name)
}

const person = (role: string, more = {}) => ({ id: 'me', org_id: 'o1', role, full_name: 'Me', custom_role_id: null, ...more })
async function open(profile: Record<string, unknown>, denials: Record<string, unknown>[] = []) {
  who = profile
  read.length = 0
  db = createFakeDb({
    users: [who], permission_denials: denials,
    projects: [{ id: 'p1', org_id: 'o1', owner_user_id: 'me', opportunity_id: null, customer_id: null, status: 'in_progress', address_text: '1 Main', created_at: '2026-12-01T00:00:00Z' }],
    production_jobs: [{ id: 'j1', org_id: 'o1', project_id: 'p1', job_number: '26-1', status: 'scheduled', sale_amount: 1000 }],
    job_payments: [{ id: 'x', job_id: 'j1', amount_cents: 40000, funding_status: null }],
  }, { onSelect: (t) => read.push(t) })
  const page = await Page({ params: { id: 'p1' } })
  return { snapshot: find(page, 'Snapshot')!, orders: find(page, 'ChangeOrders')!, read: read.includes('job_payments') }
}

it.each([['owner'], ['admin'], ['operations']])('%s: paid amount sent', async (role) => {
  const r = await open(person(role))
  expect([r.snapshot.canViewPayments, r.orders.amountCollected, r.read]).toEqual([true, 400, true])
})
it.each([['rep'], ['sales_rep'], ['closer'], ['manager']])('%s: not read, not sent, not shown as $0', async (role) => {
  const r = await open(person(role))
  expect([r.snapshot.canViewPayments, r.orders.amountCollected, r.read]).toEqual([false, null, false])
  expect(r.snapshot.contractTotal).toBe(1000)
})
it('an owner’s OFF switch hides it from operations too', async () => {
  const r = await open(person('operations'), [{ user_id: 'me', permission_name: 'money:record' }])
  expect([r.snapshot.canViewPayments, r.orders.amountCollected]).toEqual([false, null])
})
