/** @jest-environment node */
/** "Sent to payroll" on a customer file is only for a company with payroll, on the job view and the Money address alike. */
import TabBody from '@/components/customer-file/TabBody'

const mockPlan = { payrollOn: true }
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: jest.fn(async () => mockPlan.payrollOn) }))
jest.mock('@/lib/customer-file/load', () => ({ loadFile: jest.fn(async () => ({ tabs: ['job', 'money'], viewer: { orgId: 'o1' }, customer: { email: null }, canViewJobBilling: false, job: { id: 'job-0037', sale_amount: 100, payroll_sent_at: '2026-10-02T12:00:00Z' } })) }))

it.each([false, true])('follows the payroll switch (%s)', async (on) => {
  mockPlan.payrollOn = on
  const money = (await TabBody({ customerId: 'c1', dealId: 'd1', tab: 'money' })) as unknown as { props: { payrollSentAt?: string } }
  expect(money.props.payrollSentAt !== undefined).toBe(on)
  const job = (await TabBody({ customerId: 'c1', dealId: 'd1', tab: 'job' })) as unknown as { props: { moneySlot: unknown } }
  expect(JSON.stringify(job.props.moneySlot).includes('Sent to payroll')).toBe(on)
})
