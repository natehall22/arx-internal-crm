import type { HouseCode, TradeBill } from '../lib/trade-bills'
import type { BillsView } from '../lib/trade-bills-db'
import { HARNESS_BUDGET } from './fixtures'

/** One house's bills: one late, one OK to pay with money held, one waiting on a draw with papers to look at, a credit, and one paid. */
const base: Omit<TradeBill, 'id' | 'vendorId' | 'vendorName' | 'amountCents'> = {
  poId: 'po1', poLabel: '26-0037-A', billNumber: null, billDate: '2026-12-01', dueDate: null, isCredit: false, heldCents: 0, settledCents: 0, okToPay: null, costCode: 'sub', costType: 'subcontractor',
  costLineId: 'cl1', waitsOn: null, waiver: null, files: [], payments: [], papers: null, version: 1,
}
const ok = { day: '2026-12-20', by: 'Dana Cole' }
const draw4 = { id: 'dr4', label: 'Draw 4 Drywall' }

export const harnessBills = (canEdit = true): Extract<BillsView, { ready: true }> => ({
  ready: true, today: '2026-12-28', canEdit, files: { see: true, attach: canEdit },
  codes: HARNESS_BUDGET.codes,
  draws: [draw4, { id: 'dr5', label: 'Draw 5 Interior finishes' }],
  bills: [
    { ...base, id: 'b1', vendorId: 'v1', vendorName: 'Tri-County Framing', billNumber: 'TC-1182', amountCents: 1840000, settledCents: 1000000, dueDate: '2026-12-22', okToPay: ok, files: [{ documentId: 'd1', filename: 'TC-1182.pdf' }], payments: [{ id: 'p1', amountCents: 1000000, paidOn: '2026-12-10', method: 'check', checkNumber: '1041', note: null, by: 'Dana Cole' }] },
    { ...base, id: 'b2', vendorId: 'v2', vendorName: 'Blue Ridge Plumbing and Gas Company', billNumber: '30-771', amountCents: 960000, heldCents: 96000, dueDate: '2026-12-30', okToPay: ok },
    { ...base, id: 'b3', vendorId: 'v3', vendorName: 'Carolina Drywall', billNumber: '5520', amountCents: 1475050, dueDate: '2027-01-15', waitsOn: { ...draw4, over: null }, papers: 'Carolina Drywall’s insurance is only good to Dec 12, 2026. No W-9 on file for Carolina Drywall' },
    { ...base, id: 'b4', vendorId: 'v1', vendorName: 'Tri-County Framing', billNumber: 'CR-20', amountCents: 45000, isCredit: true },
    { ...base, id: 'b5', vendorId: 'v5', vendorName: 'Piedmont Concrete', billNumber: '889', amountCents: 2100000, settledCents: 2100000, okToPay: ok, waiver: { documentId: 'd5', filename: 'Piedmont waiver.pdf' } },
  ],
})

/** The same for a roofer: no cost codes (Project tools off) and nothing waits on a draw (no funding plan). */
export const harnessRooferBills = (): ReturnType<typeof harnessBills> => {
  const v = harnessBills()
  const names: Record<string, string> = { b1: 'ABC Supply', b2: 'Queen City Gutters and Siding', b3: 'Lake Norman Tear-Off', b4: 'ABC Supply', b5: 'Dumpster Bros' }
  return { ...v, codes: [], draws: [], bills: v.bills.map((b) => ({ ...b, vendorName: names[b.id], costCode: null, waitsOn: null, papers: b.papers?.replaceAll('Carolina Drywall', names.b3) ?? null })) }
}

export const HARNESS_HOUSE: Record<string, HouseCode> = {
  materials: { orderedCents: 3600000, billedCents: 3100000, paidCents: 2400000, toComeCents: 500000 },
  sub: { orderedCents: 3350000, billedCents: 3350000, paidCents: 3100000, toComeCents: 0 },
}

export const HARNESS_BID = {
  withCost: true, codes: HARNESS_BUDGET.codes,
  sections: [
    { section: 'Materials', priceCents: 5600000, costCents: 4200000, missing: 0, code: 'materials' },
    { section: 'Framing labor', priceCents: 2600000, costCents: 1800000, missing: 0, code: null },
    { section: 'Permits and fees', priceCents: 120000, costCents: null, missing: 1, code: null },
  ],
}
