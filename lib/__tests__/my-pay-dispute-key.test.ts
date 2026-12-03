import { disputeKindOf, disputeLabelFor, sameDisputeLine } from '@/lib/my-pay-dispute-key'

const J = '00000000-0000-4000-8000-000000000001'
const P = '00000000-0000-4000-8000-0000000000aa'

describe('which line a question belongs to', () => {
  it('an old-title question (before the new labels) still attaches to its commission line', () => {
    const stored = { label: '26-0141 · 12 Elm St', jobId: J, periodId: null }
    expect(sameDisputeLine(stored, { label: disputeLabelFor('Commission', '26-0141 · Ashley Gaines · 12 Elm St'), jobId: J, periodId: null })).toBe(true)
  })
  it('a renamed customer or street does not detach it', () => {
    const stored = { label: '26-0141 · Ashley Gaines · 12 Elm St', jobId: J, periodId: P }
    expect(sameDisputeLine(stored, { label: '26-0141 · Ashley Gaines-Smith · 14 Elm St', jobId: J, periodId: P })).toBe(true)
  })
  it('a job\'s commission line and its fix are separate lines', () => {
    const title = '26-0141 · Ashley Gaines · 12 Elm St'
    const commission = { label: disputeLabelFor('Commission', title), jobId: J, periodId: null }
    const fix = { label: disputeLabelFor('Adjustment', title), jobId: J, periodId: null }
    expect(disputeKindOf(fix.label)).toBe('Adjustment')
    expect(sameDisputeLine(commission, fix)).toBe(false)
    expect(sameDisputeLine(fix, commission)).toBe(false)
    expect(sameDisputeLine(fix, fix)).toBe(true)
  })
  it('another week is another line; with no job it falls back to the label', () => {
    expect(sameDisputeLine({ label: 'x', jobId: J, periodId: P }, { label: 'x', jobId: J, periodId: null })).toBe(false)
    expect(sameDisputeLine({ label: 'Hourly · Hourly' }, { label: 'Hourly · Hourly' })).toBe(true)
    expect(sameDisputeLine({ label: 'Hourly · Hourly' }, { label: 'Bonus · Spiff' })).toBe(false)
  })
})
