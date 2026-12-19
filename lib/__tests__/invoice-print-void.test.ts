import { invoicePrintState } from '@/lib/invoice-print-state'

describe('invoicePrintState', () => {
  it('void never shows a balance, pay instructions or due date, even with money left', () => {
    expect(invoicePrintState('void', 100)).toEqual({ kind: 'void', showBalance: false, showPayInstructions: false, showDueDate: false })
    expect(invoicePrintState('void', 0).kind).toBe('void')
  })
  it('paid shows PAID with no pay instructions', () => {
    expect(invoicePrintState('paid', 0)).toMatchObject({ kind: 'paid', showPayInstructions: false, showBalance: true })
  })
  it('an open invoice shows the balance and instructions', () => {
    expect(invoicePrintState('sent', 5000)).toMatchObject({ kind: 'due', showPayInstructions: true, showDueDate: true })
  })
})
