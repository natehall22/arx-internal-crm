/** @jest-environment node */
/** The claim routes: closed when the insurance switch is off (ARX-unchanged for companies that never turn it on), closed to people without the right access. */
import { NextResponse } from 'next/server'

const state = { featureOn: true, canEdit: true, canJobBoard: true, canBill: true, hidden: false, super: false }
const reads: string[] = []

jest.mock('@/lib/auth', () => ({ requireAuthApi: jest.fn(async () => ({ authUser: { id: 'u1' }, profile: { id: 'u1', org_id: 'org-a', role: 'operations', full_name: 'Op' } })) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))
jest.mock('@/lib/category-scope', () => ({ jobHiddenFrom: jest.fn(async () => state.hidden) }))
jest.mock('@/lib/ops-access', () => ({ resolveOpsAccess: jest.fn(async () => ({ canEditJobs: state.canEdit, canJobBoard: state.canJobBoard })) }))
jest.mock('@/lib/finance-access', () => ({ callerCanAccessJobBilling: jest.fn(async () => state.canBill) }))
jest.mock('@/lib/online-payments/access', () => ({ crossSiteWrite: () => false }))
jest.mock('@/lib/super-admin', () => ({ isSuperAdmin: () => state.super }))
jest.mock('@/lib/org-features-server', () => ({
  orgFeatureOffResponse: jest.fn(async () => (state.featureOn ? null : NextResponse.json({ error: 'off', code: 'feature_off' }, { status: 403 }))),
  isOrgFeatureOn: jest.fn(async () => state.featureOn),
}))
const view = jest.fn(async (_a: unknown, _o: string, _j: string, o: { canBill: boolean }) => { reads.push('view'); return { jobId: 'j1', money: o.canBill ? { carrierOwedCents: 1 } : null } })
const invoice = jest.fn(async () => ({ ok: true, invoiceId: 'i', number: 'INV-1', amountCents: 100 }))
jest.mock('@/lib/insurance-claims/db', () => ({
  CLAIM_MONEY_PATCH_KEYS: ['deductibleCents', 'supplementRequestedCents'],
  loadClaimView: (...a: unknown[]) => view(...(a as [never, never, never, never])),
  parseClaimPatch: jest.requireActual('@/lib/insurance-claims/db').parseClaimPatch,
  saveClaimPatch: jest.fn(async () => ({ ok: true })),
  createStageInvoice: (...a: unknown[]) => (invoice as unknown as (...x: unknown[]) => unknown)(...a),
  bookAdjusterMeeting: jest.fn(async () => ({ ok: true, syncError: null })),
  clearAdjusterMeeting: jest.fn(async () => ({ ok: true })),
  loadClaimSettings: jest.fn(async () => ({})),
}))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: jest.fn(async () => 'America/Chicago') }))
jest.mock('@/lib/org-settings', () => ({ mergeOrgSettings: jest.fn(async () => ({ error: null })) }))

import { GET, PATCH } from '@/app/api/ops/jobs/[id]/claim/route'
import { POST as INVOICE } from '@/app/api/ops/jobs/[id]/claim/invoice/route'
import { PATCH as SETTINGS } from '@/app/api/admin/insurance-claims/route'

const P = { params: { id: 'j1' } }
const req = (body?: unknown) => new Request('http://x.test/api', { method: 'POST', body: JSON.stringify(body ?? {}) })

beforeEach(() => {
  Object.assign(state, { featureOn: true, canEdit: true, canJobBoard: true, canBill: true, hidden: false, super: false })
  reads.length = 0
  invoice.mockClear()
})

it('switch off: every claim route answers 403 and reads nothing', async () => {
  state.featureOn = false
  expect((await GET(req(), P)).status).toBe(403)
  expect((await PATCH(req({ nextStep: 'x' }), P)).status).toBe(403)
  expect((await INVOICE(req({ kind: 'acv' }), P)).status).toBe(403)
  expect((await SETTINGS(req({ nextSteps: true })))?.status).toBe(404)
  expect(reads).toEqual([])
})
it('a job the person may not see is a 404', async () => {
  state.hidden = true
  expect((await GET(req(), P)).status).toBe(404)
  expect((await INVOICE(req({ kind: 'acv' }), P)).status).toBe(404)
})
it('no job-board access = 403; no billing access = no money in the view and no invoice', async () => {
  state.canJobBoard = false
  state.canEdit = false
  expect((await GET(req(), P)).status).toBe(403)
  state.canJobBoard = true
  state.canBill = false
  const body = await (await GET(req(), P)).json()
  expect(body.claim.money).toBeNull()
  expect((await INVOICE(req({ kind: 'acv' }), P)).status).toBe(403)
  expect(invoice).not.toHaveBeenCalled()
})
it('money fields on the claim need billing access', async () => {
  state.canBill = false
  expect((await PATCH(req({ deductibleCents: 100 }), P)).status).toBe(403)
  expect((await PATCH(req({ nextStep: 'Call' }), P)).status).toBe(200)
})
it('an invoice needs a real kind and a positive amount; settings are owners only', async () => {
  expect((await INVOICE(req({ kind: 'bogus' }), P)).status).toBe(400)
  expect((await INVOICE(req({ kind: 'acv', amount: '-3' }), P)).status).toBe(400)
  expect((await INVOICE(req({ kind: 'acv' }), P)).status).toBe(200)
  expect((await SETTINGS(req({ nextSteps: false })))?.status).toBe(403)
  state.super = true
  expect((await SETTINGS(req({ nextSteps: false })))?.status).toBe(200)
})
