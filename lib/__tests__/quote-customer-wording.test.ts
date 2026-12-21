import { quoteAgreeLabel, quoteDueLine, quoteDueText, quoteOpenState, quoteTaxRows } from '@/lib/quotes/customer-wording'

describe('customer quote wording (one source for the web page and the iPhone app)', () => {
  it('agree label: one-time with terms and recurring, service only, recurring only', () => {
    expect(quoteAgreeLabel({ hasOneTime: true, drawnSignature: false, hasRecurring: true, hasTerms: true, totalCents: 123456 })).toBe('I approve this quote for $1,234.56 and the recurring service above and agree to the terms.')
    expect(quoteAgreeLabel({ hasOneTime: true, drawnSignature: true, hasRecurring: false, hasTerms: false, totalCents: 30000 })).toBe('I approve this quote for $300.00.')
    expect(quoteAgreeLabel({ hasOneTime: false, drawnSignature: true, hasRecurring: true, hasTerms: true, totalCents: 0 })).toBe('I agree to the service above and agree to the terms.')
    expect(quoteAgreeLabel({ hasOneTime: false, drawnSignature: false, hasRecurring: true, hasTerms: false, totalCents: 0 })).toBe('I approve the recurring service above.')
  })
  it('due text and open state', () => {
    const due = (hasOneTime: boolean, totalCents: number, mode: string) => quoteDueText({ hasOneTime, totalCents, deposit: { mode, percent: 25, fixedCents: 0 } })
    expect(due(true, 10000, 'percent')).toEqual({ label: 'Deposit due after you approve', cents: 2500 })
    expect(quoteDueLine(due(true, 10000, 'percent'))).toBe('Deposit due after you approve: $25.00')
    expect(due(true, 10000, 'none')).toBeNull()
    expect(quoteDueLine(due(true, 10000, 'none'))).toBe('')
    expect(due(false, 0, 'percent')).toEqual({ label: 'Nothing due today', cents: 0 })
    expect(quoteDueLine(due(false, 0, 'percent'))).toBe('Nothing due today')
    const now = Date.parse('2027-03-20T12:00:00Z')
    expect(quoteOpenState({ status: 'sent', expires_at: '2027-03-21T00:00:00Z' }, now)).toBe('open')
    expect(quoteOpenState({ status: 'sent', expires_at: '2027-03-19T00:00:00Z' }, now)).toBe('expired')
    expect(quoteOpenState({ status: 'accepted' }, now)).toBe('unavailable')
  })
  it('tax rows: exempt and legacy', () => {
    expect(quoteTaxRows({ legacy: false, exempt: true, taxCents: 0, taxLines: [] }, { kind: 'rates', rates: [], exempt: true } as never)).toEqual([{ label: 'Sales tax (exempt)', cents: 0 }])
    expect(quoteTaxRows({ legacy: true, exempt: false, taxCents: 700, taxLines: [] }, { kind: 'legacy', percent: 7 })[0].cents).toBe(700)
  })
})
