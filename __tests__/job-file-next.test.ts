import { pickJobNext } from '@/lib/customer-file/job-next'
import type { NextStepInput } from '@/lib/job-tabs'

const stage = { label: 'Mark installed', tab: 'job' as const }
const job = { id: 'j', status: 'scheduled', scheduled_date: '2026-12-29', materials_status: null }
const input = { jobStatus: 'scheduled', materialsKey: 'received', trades: [{ status: 'scheduled', scheduled_date: '2026-12-29', install_days: 1 }], todayYmd: '2026-12-26', balanceOwedCents: null, materialsStep: true, allowed: ['crews', 'materials'] } as NextStepInput

test('one next step: materials first, "Mark installed" only from the install day, nothing when nothing waits', () => {
  expect(pickJobNext(job, stage, { ...input, materialsKey: 'not_ordered' })).toEqual({ label: 'Order materials', tab: 'job' })
  expect(pickJobNext(job, stage, input)).toBeNull()
  expect(pickJobNext(job, stage, { ...input, todayYmd: '2026-12-29' })).toEqual(stage)
  expect(pickJobNext({ ...job, status: 'complete' }, { label: 'Collect payment', tab: 'money' }, input)).toEqual({ label: 'Collect payment', tab: 'money' })
})
