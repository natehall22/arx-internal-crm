/** @jest-environment node */
/** Supplier bills page: the pure rules, who may open it, the menu, and what QuickBooks is sent. */
import { readFileSync } from 'fs'

import { alreadyOnJob, billMatches, dueFromTerms, groupBySupplier, inFilter, nearlySameName, termsText, whereBillGoes, type BillRow } from '@/lib/bill-entry'
import { voidingDoes } from '@/lib/trade-bills'
import type { EffectivePermissionsResult } from '@/lib/effective-permissions'
import { navContextFor } from '@/lib/nav-context'
import { menuGroups, visibleNav } from '@/lib/nav-config'
import { buildBillBody } from '@/lib/quickbooks/builders'
import type { CrmBill } from '@/lib/quickbooks/crm'
import { EMPTY_QB_SETTINGS } from '@/lib/quickbooks/mapping'
import { sortBills } from '@/lib/trade-bills'
import { mayOpenBills } from '@/lib/trade-bills-access'

const today = '2026-12-28'
const row = (o: Partial<BillRow>): BillRow => ({ id: 'x', vendorId: 'v1', vendorName: 'Tryon', billNumber: null, billDate: null, dueDate: null, isCredit: false, amountCents: 10000, heldCents: 0, settledCents: 0, okToPay: false, waitsOnDraw: false, quickBooks: null, jobId: 'j', visitId: null, ref: '26-1', customer: null, address: null, ...o })

describe('the list', () => {
  it('one group per supplier with what is open, late and next due; late first; a credit is not owed', () => {
    const g = groupBySupplier(sortBills([
      row({ id: 'a', vendorId: 'v2', vendorName: 'Ridge', dueDate: '2026-12-30' }),
      row({ id: 'b', dueDate: '2026-12-20', settledCents: 4000, heldCents: 1000 }), row({ id: 'c', dueDate: '2027-01-09' }), row({ id: 'd', isCredit: true, amountCents: 700 }),
      row({ id: 'e', vendorId: 'v3', vendorName: 'Zed' }),
      // All that is left is held back: nothing to pay, so not late.
      row({ id: 'f', vendorId: 'v4', vendorName: 'Held', dueDate: '2026-12-01', settledCents: 9000, heldCents: 1000 }),
    ], today), today)
    expect(g.map((x) => [x.name, x.openCents, x.lateCents, x.lateCount, x.creditCents, x.nextDue])).toEqual([['Tryon', 16000, 5000, 1, 700, '2027-01-09'], ['Ridge', 10000, 0, 0, 0, '2026-12-30'], ['Held', 1000, 0, 0, 0, null], ['Zed', 10000, 0, 0, 0, null]])
  })
  it('search: every word, in any order, over supplier, number, job, customer, address and amount', () => {
    const b = row({ vendorName: 'Tryon Supply', billNumber: 'INV-88', ref: '26-0041', customer: 'Marcus Bell', address: '4 Oak St', amountCents: 412050 })
    for (const q of ['tryon bell', '#inv-88', '26-0041', 'oak', '$4,120.50', '4120.50']) expect([q, billMatches(b, q)]).toEqual([q, true])
    expect(billMatches(b, 'tryon smith')).toBe(false)
  })
})

describe('terms', () => {
  it.each([
    ['2026-12-02', { days: 30, day: null }, '2027-01-01'], ['2026-12-31', { days: 0, day: null }, '2026-12-31'],
    ['2026-12-02', { days: null, day: 10 }, '2027-01-10'], ['2027-01-15', { days: null, day: 31 }, '2027-02-28'], ['2028-01-31', { days: null, day: 30 }, '2028-02-29'],
    ['2027-03-01', { days: 14, day: null }, '2027-03-15'], ['2026-10-31', { days: 7, day: null }, '2026-11-07'], ['2026-12-02', { days: null, day: null }, null],
  ])('%s with %j is due %s', (date, t, due) => expect(dueFromTerms(date, t)).toBe(due))
  it('in words', () => expect([{ days: 30, day: null }, { days: 1, day: null }, { days: 0, day: null }, { days: null, day: 1 }, { days: null, day: 22 }, { days: null, day: 11 }, { days: null, day: 31 }, { days: null, day: null }].map(termsText)).toEqual(['due 30 days after the bill', 'due 1 day after the bill', 'due the day of the bill', 'due the 1st of the next month', 'due the 22nd of the next month', 'due the 11th of the next month', 'due the last day of the next month', null]))
})

it('voiding says what really happens to the job', () => {
  const b = { amountCents: 40000, costLineId: 'l', tiedCostCents: 100000, partOfCost: true }
  expect(voidingDoes({ ...b, restOfCost: 'here' })).toBe('Its $400 goes back to the cost it was part of. The job’s total stays the same.')
  expect(voidingDoes({ ...b, restOfCost: 'billed' })).toBe('The job’s total goes down by $400: another bill already took the rest of that cost.')
  expect(voidingDoes({ ...b, restOfCost: 'gone' })).toBe('The job’s total goes down by $400: the rest of that cost was deleted.')
  expect(voidingDoes({ ...b, partOfCost: false })).toBe('The cost it was matched to stays on the job, back at $1,000.')
  expect(voidingDoes({ ...b, partOfCost: false, tiedCostCents: 40000 })).toBe('The cost it was matched to stays on the job.')
  expect(voidingDoes({ ...b, tiedCostCents: null, partOfCost: false })).toBe('Its cost comes off the job.')
  expect(voidingDoes({ ...b, costLineId: null })).toBe('')
})
it('nearly the same supplier name', () => {
  for (const [a, b] of [['ABC Supply', 'ABC Supply Co.'], ['ABC Supply', 'abc suply'], ['Tryon Bldg Supply', 'Tryon Bdlg Supply'], ['Smith & Sons', 'Smith and Sons LLC'], ['Lowe’s', 'Lowes'], ['Ridge Metals', 'Ridge Metals Charlotte']]) expect([a, b, nearlySameName(a, b)]).toEqual([a, b, true])
  for (const [a, b] of [['ABC Supply', 'ABC Roofing'], ['Ace', 'Ale'], ['Queen City Gutters', 'Queen City Siding'], ['', 'ABC'], ['LLC', 'Inc']]) expect([a, b, nearlySameName(a, b)]).toEqual([a, b, false])
})

it('says where a bill goes, for every state a company can be in', () => {
  const on = { state: 'on', startDate: '2026-06-01' } as const
  expect(whereBillGoes(on, '2026-06-01')).toEqual({ sent: true, text: 'Goes to QuickBooks within about 10 minutes. Don’t type it there.' })
  expect(whereBillGoes(on, '2026-05-31')).toEqual({ sent: false, text: 'Stays here. It is dated before Jun 1, 2026, the day sending to QuickBooks starts.' })
  expect(whereBillGoes({ state: 'reconnect', startDate: '2026-06-01' }, '2026-05-31').sent).toBe(false)
  expect((['none', 'off', 'reconnect', 'setup'] as const).map((state) => whereBillGoes({ state, startDate: null }, today).sent)).toEqual([false, false, true, true])
})

describe('is it already on the job?', () => {
  const line = (o: object) => ({ id: 'l', description: 'Shingles', amountCents: 10000, vendorId: null, vendorName: null, source: 'manual', approved: false, day: null, ...o })
  const b = (o: object) => ({ id: 'b', vendorId: 'v1', vendorName: 'Tryon', billNumber: 'A', amountCents: 10000, isCredit: false, billDate: null, costLineId: null, ...o })
  const bill = { vendorId: 'v1', vendorName: 'Tryon Supply', billNumber: '7', amountCents: 10000 }
  it('this supplier at any amount, no supplier at the same amount; never one with its bill, a credit, crew time or the lender fee', () => {
    const got = alreadyOnJob(bill, [line({ id: 'far', vendorId: 'v1', amountCents: 500 }), line({ id: 'same' }), line({ id: 'off', amountCents: 9999 }), line({ id: 'other', vendorId: 'v2', vendorName: 'Ridge' }), line({ id: 'alike', vendorId: 'v3', vendorName: 'Tryon Suply' }), line({ id: 'neg', vendorId: 'v1', amountCents: -10000 }), line({ id: 'taken', vendorId: 'v1' }), line({ id: 'time', source: 'time_entries' }), line({ id: 'old', source: null, vendorId: 'v1' }), line({ id: 'vb', source: 'vendor_bill', vendorId: 'v1' })], [b({ costLineId: 'taken' })])
    expect(got.map((c) => c.id)).toEqual(['same', 'alike', 'old', 'far'])
  })
  it('a bill of the same amount only when one of the two has no number', () => {
    expect(alreadyOnJob(bill, [], [b({}), b({ id: 'none', billNumber: null }), b({ id: 'less', billNumber: null, amountCents: 1 }), b({ id: 'credit', billNumber: null, isCredit: true })]).map((c) => [c.kind, c.id])).toEqual([['bill', 'none']])
    expect(alreadyOnJob({ ...bill, billNumber: null }, [], [b({})])).toHaveLength(1)
  })
})

describe('who', () => {
  const perms = (names: string[], o: Partial<EffectivePermissionsResult> = {}): EffectivePermissionsResult => ({ fullAccess: false, permissionNames: new Set(names), ...o })
  const board = ['jobs:view']
  it('money:record changes, financials looks; nobody without the job board, no field role, no closer, nobody with the money switch off', () => {
    expect(mayOpenBills({ role: 'operations' }, perms([...board, 'money:record']))).toEqual({ see: true, edit: true })
    expect(mayOpenBills({ role: 'accounting' }, perms([...board, 'reports:financials']))).toEqual({ see: true, edit: false })
    expect(mayOpenBills({ role: 'accounting' }, perms(board, { customRoleName: 'finance_admin' }))).toEqual({ see: true, edit: true })
    const no = { see: false, edit: false }
    expect(mayOpenBills({ role: 'operations' }, perms(board))).toEqual(no)
    expect(mayOpenBills({ role: 'operations' }, perms(['money:record']))).toEqual(no)
    expect(mayOpenBills({ role: 'admin' }, perms([], { fullAccess: true, denied: new Set(['money:record']) }))).toEqual(no)
    for (const role of ['rep', 'sales_rep', 'closer', 'setter', 'canvasser', 'field_tech']) expect([role, mayOpenBills({ role }, perms([...board, 'money:record', 'reports:financials']))]).toEqual([role, no])
    expect(mayOpenBills({ role: 'rep', is_super_admin: true }, perms([], { fullAccess: true })).see).toBe(true)
  })
  it('the menu: only with the switch on AND the server’s yes; under Money, and nobody else’s menu moves', () => {
    const menu = (tradeBills: boolean | undefined, bills?: boolean) => {
      const nav = visibleNav(navContextFor({ role: 'owner', superAdmin: true, fullAccess: true, permissionNames: new Set(), permsReady: true, features: tradeBills === undefined ? undefined : { tradeBills }, bills }))
      return menuGroups(nav).find((g) => g.id === 'money')!.items.map((i) => i.href)
    }
    expect(menu(true, true)).toContain('/ops/bills')
    for (const off of [menu(false, true), menu(true, false), menu(true), menu(undefined, true)]) expect(off).toEqual(menu(true, true).filter((h) => h !== '/ops/bills'))
  })
})

describe('what the review found', () => {
  it('(M3) never says "stays here" about a bill that may go later; off says only what is so', () => {
    expect(whereBillGoes({ state: 'none', startDate: null }, today)).toEqual({ sent: false, text: 'Not sent to QuickBooks for now. If sending is turned on later, bills dated after the start date go too.' })
    expect(whereBillGoes({ state: 'off', startDate: null }, today).text).toBe('Not sent to QuickBooks for now: sending bills is turned off.')
  })
  it('(L2) the database stores every column of the one cost writer’s row, and no other', async () => {
    const { costLineRow } = await import('@/lib/job-cost-ledger')
    const row = await costLineRow({} as never, { orgId: 'o', jobId: 'j', userId: 'u', description: 'd', amount: 1, costType: 'material', vendorId: 'v', source: 'vendor_bill', incurredOn: '2026-12-01', costCode: 'c' })
    const sql = readFileSync('supabase/migrations/202612290520_all_bills.sql', 'utf8')
    const stored = sql.match(/insert into public\.job_cost_lines \(([^)]+)\)/)![1].split(',').map((c) => c.trim())
    expect(stored.filter((c) => c !== 'purchase_order_bill_id').sort()).toEqual(Object.keys(row).sort())
    expect(sql.match(/insert into public\.job_cost_lines/g)).toHaveLength(1)
  })
  it('the top cards: late, due soon, OK to pay, and everything owed', () => {
    const list = [row({ id: 'late', dueDate: '2026-12-01' }), row({ id: 'soon', dueDate: today, okToPay: true }), row({ id: 'far', dueDate: '2027-03-01' }), row({ id: 'held', dueDate: '2026-12-01', heldCents: 10000, okToPay: true }), row({ id: 'credit', isCredit: true })]
    const by = (f: Parameters<typeof inFilter>[1]) => list.filter((b) => inFilter(b, f, today)).map((b) => b.id)
    expect([by('late'), by('soon'), by('ok'), by('owed').length]).toEqual([['late'], ['soon'], ['soon'], 5])
    expect(groupBySupplier([...list, row({ id: 'none' })], today)[0].noDue).toBe(1)
  })
})

describe('the QuickBooks body', () => {
  const bill: CrmBill = { id: 'b1', vendorId: 'v', jobId: 'j', billNumber: 'OLD-1', billDate: '2026-12-01', amountCents: 123456, isCredit: false, costType: 'material', notes: null, voided: false, poNumber: '26-1-A' }
  const ctx = { settings: { ...EMPTY_QB_SETTINGS, bills: { enabled: true, expenseAccountId: 'x', classId: null } }, vendorRef: '9', jobCustomerRef: '8' }
  const asBefore = '{"VendorRef":{"value":"9"},"TxnDate":"2026-12-01","DocNumber":"OLD-1","PrivateNote":"[crm:bill:b1]","Line":[{"Amount":1234.56,"Description":"PO 26-1-A — material","DetailType":"AccountBasedExpenseLineDetail","AccountBasedExpenseLineDetail":{"AccountRef":{"value":"x"},"CustomerRef":{"value":"8"},"BillableStatus":"NotBillable"}}]}'
  it('no due date: byte for byte what was sent before; a due date adds that one field; a credit never has one', () => {
    expect(JSON.stringify(buildBillBody(bill, ctx).body)).toBe(asBefore)
    expect(JSON.stringify(buildBillBody({ ...bill, dueDate: null, tiedCostId: null }, ctx).body)).toBe(asBefore)
    const { DueDate, ...rest } = buildBillBody({ ...bill, dueDate: '2026-12-31' }, ctx).body
    expect(DueDate).toBe('2026-12-31')
    expect(JSON.stringify(rest)).toBe(asBefore)
    expect(buildBillBody({ ...bill, isCredit: true, dueDate: '2026-12-31' }, ctx).body).not.toHaveProperty('DueDate')
  })
})
