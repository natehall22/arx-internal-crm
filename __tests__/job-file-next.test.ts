import type { SupabaseClient } from '@supabase/supabase-js'

import { jobFileNext, pickJobNext } from '@/lib/customer-file/job-next'
import type { NextStepInput } from '@/lib/job-tabs'

jest.mock('@/lib/job-invoice-tax', () => ({ ...jest.requireActual('@/lib/job-invoice-tax'), loadJobInvoiceFacts: async () => new Map() }))

const stage = { label: 'Mark installed', tab: 'job' as const }
const job = { id: 'j', status: 'scheduled', scheduled_date: '2026-12-29', materials_status: null }
const input = { jobStatus: 'scheduled', materialsKey: 'received', trades: [{ status: 'scheduled', scheduled_date: '2026-12-29', install_days: 1 }], todayYmd: '2026-12-26', balanceOwedCents: null, materialsStep: true, allowed: ['crews', 'materials'] } as NextStepInput

test('one next step: materials first, "Mark installed" only from the install day, nothing when nothing waits', () => {
  expect(pickJobNext(job, stage, { ...input, materialsKey: 'not_ordered' })).toEqual({ label: 'Order materials', tab: 'job', jobTab: 'materials' })
  expect(pickJobNext(job, stage, input)).toBeNull()
  expect(pickJobNext(job, stage, { ...input, todayYmd: '2026-12-29' })).toEqual(stage)
  expect(pickJobNext({ ...job, status: 'complete' }, { label: 'Collect payment', tab: 'money' }, input)).toEqual({ label: 'Collect payment', tab: 'money' })
})

describe('a finished job asks for money only while money is owed (lib/job-collection.ts)', () => {
  const collect = { label: 'Collect payment', tab: 'money' as const }
  const done = { ...job, status: 'complete', sale_amount: 1000 }
  const paid = (cents: number) => ({ from: () => ({ select: () => ({ eq: async () => ({ data: [{ amount_cents: cents, funding_status: null }] }) }) }) }) as unknown as SupabaseClient

  test('balance owed', async () => expect(await jobFileNext(paid(40_000), 'o', done, collect, true)).toEqual(collect))
  test('paid', async () => expect(await jobFileNext(paid(100_000), 'o', done, collect, true)).toEqual({ label: 'Mark collected', tab: 'job', act: 'collect' }))
  test('a few cents short is paid; more than the tolerance is not', async () => {
    expect(await jobFileNext(paid(99_996), 'o', done, collect, true)).toEqual({ label: 'Mark collected', tab: 'job', act: 'collect' })
    expect(await jobFileNext(paid(99_990), 'o', done, collect, true)).toEqual(collect)
  })
  test('no billing access: nothing about money', async () => expect(await jobFileNext(paid(0), 'o', done, collect, false)).toBeNull())
})
