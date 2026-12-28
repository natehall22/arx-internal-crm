/** @jest-environment jsdom */
import { render } from '@testing-library/react'

import AddPaymentModal from '@/components/ops/AddPaymentModal'

jest.mock('@/hooks/useOrgFeatures', () => ({ useOrgTimeZone: () => 'America/New_York' }))

const amount = (owedCents?: number) => (render(<AddPaymentModal jobId="j1" onClose={() => {}} onSave={() => {}} owedCents={owedCents} />).container.querySelector('input[type="number"]') as HTMLInputElement).value

describe('Add Payment starts with what is owed', () => {
  it('prefills the amount, and stays empty when nothing is owed', () => {
    expect(amount(12178)).toBe('121.78')
    expect(amount(0)).toBe('')
    expect(amount()).toBe('')
  })
})
