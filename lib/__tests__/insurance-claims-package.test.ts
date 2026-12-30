/** @jest-environment node */
/** Depreciation package: the route is closed without billing access or the switch; nothing is sent without the fingerprint; the text stays a neutral transmittal. */
import { NextResponse } from 'next/server'

const state = { featureOn: true, canEdit: true, canBill: true }
jest.mock('@/lib/auth', () => ({ requireAuthApi: jest.fn(async () => ({ authUser: { id: 'u1' }, profile: { id: 'u1', org_id: 'org-a', role: 'operations', full_name: 'Op' } })) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))
jest.mock('@/lib/category-scope', () => ({ jobHiddenFrom: jest.fn(async () => false) }))
jest.mock('@/lib/ops-access', () => ({ resolveOpsAccess: jest.fn(async () => ({ canEditJobs: state.canEdit })) }))
jest.mock('@/lib/finance-access', () => ({ callerCanAccessJobBilling: jest.fn(async () => state.canBill) }))
jest.mock('@/lib/online-payments/access', () => ({ crossSiteWrite: () => false }))
jest.mock('@/lib/org-features-server', () => ({
  orgFeatureOffResponse: jest.fn(async () => (state.featureOn ? null : NextResponse.json({ error: 'off' }, { status: 403 }))),
}))
const send = jest.fn(async () => ({ ok: true as const, to: 'a@b.co' }))
const preview = jest.fn(async () => ({ fingerprint: 'f' }))
const invoicePdf = jest.fn(async () => ({ filename: 'invoice-1.pdf', content: Buffer.from('%PDF') }))
jest.mock('@/lib/insurance-claims/package', () => ({
  previewPackage: (...a: unknown[]) => (preview as unknown as (...x: unknown[]) => unknown)(...a),
  previewPackageInvoice: (...a: unknown[]) => (invoicePdf as unknown as (...x: unknown[]) => unknown)(...a),
  sendPackage: (...a: unknown[]) => (send as unknown as (...x: unknown[]) => unknown)(...a),
}))

import { GET, POST } from '@/app/api/ops/jobs/[id]/claim/package/route'

const P = { params: { id: 'j1' } }
const post = (b?: unknown) => new Request('http://x.test/api', { method: 'POST', body: JSON.stringify(b ?? {}) })

beforeEach(() => { Object.assign(state, { featureOn: true, canEdit: true, canBill: true }); send.mockClear(); preview.mockClear() })

describe('package route', () => {
  it('is closed when the insurance switch is off', async () => {
    state.featureOn = false
    expect((await GET(new Request('http://x.test'), P))?.status).toBe(403)
    expect((await POST(post({ fingerprint: 'f' }), P))?.status).toBe(403)
    expect(preview).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })
  it('needs billing access and job editing', async () => {
    state.canBill = false
    expect((await POST(post({ fingerprint: 'f' }), P))?.status).toBe(403)
    state.canBill = true
    state.canEdit = false
    expect((await GET(new Request('http://x.test'), P))?.status).toBe(403)
    expect(send).not.toHaveBeenCalled()
  })
  it('does not send without the fingerprint of a preview', async () => {
    expect((await POST(post({}), P))?.status).toBe(400)
    expect(send).not.toHaveBeenCalled()
    expect((await POST(post({ fingerprint: 'f', resend: true }), P))?.status).toBe(200)
    expect(send).toHaveBeenCalledWith(expect.anything(), 'org-a', expect.anything(), 'j1', { fingerprint: 'f', resend: true, linePrices: true })
  })
  it('passes the line-price choice on, to the preview, the invoice copy and the send; one it cannot read sends nothing', async () => {
    await GET(new Request('http://x.test/p'), P)
    await GET(new Request('http://x.test/p?linePrices=0'), P)
    expect(preview.mock.calls.map((c) => (c as unknown[])[4])).toEqual([true, false])
    const pdf = await GET(new Request('http://x.test/p?linePrices=0&invoice=1'), P)
    expect([pdf!.status, pdf!.headers.get('content-type'), pdf!.headers.get('cache-control')]).toEqual([200, 'application/pdf', 'no-store'])
    expect(invoicePdf).toHaveBeenCalledWith(expect.anything(), 'org-a', 'j1', false)
    await POST(post({ fingerprint: 'f', linePrices: false }), P)
    expect(send).toHaveBeenLastCalledWith(expect.anything(), 'org-a', expect.anything(), 'j1', { fingerprint: 'f', resend: false, linePrices: false })
    send.mockClear()
    expect((await POST(post({ fingerprint: 'f', linePrices: 'false' }), P))!.status).toBe(400)
    expect(send).not.toHaveBeenCalled()
    state.canBill = false
    expect((await GET(new Request('http://x.test/p?invoice=1'), P))!.status).toBe(403)
  })
})

describe('package text', () => {
  it('is a plain transmittal with no advice', () => {
    const { buildPackageText, packageFingerprint } = jest.requireActual('@/lib/insurance-claims/package') as typeof import('@/lib/insurance-claims/package')
    const { subject, text } = buildPackageText({ companyName: 'Co', claimNumber: 'C-1', customerName: 'Pat', address: '1 Main St', jobNumber: '26-1', attached: ['Certificate of completion'], senderName: 'Sam' })
    expect(subject).toContain('C-1')
    expect(text).toContain('- Certificate of completion')
    expect(text).not.toMatch(/deductible|waive|coverage|owe/i)
    const base = { to: 'a@b.co', subject, text, certificate: true, invoiceId: 'i', invoiceTotal: 100, photoIds: ['p1'] }
    expect(packageFingerprint(base)).toBe(packageFingerprint({ ...base }))
    expect(packageFingerprint(base)).not.toBe(packageFingerprint({ ...base, invoiceTotal: 101 }))
  })
})
