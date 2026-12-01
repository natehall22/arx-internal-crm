import { workStepLink } from '@/lib/customer-file/next-step'

const base = '/c/c1/d/d1'
describe('workStepLink', () => {
  it("opens this deal's Job tab when the person has it", () => {
    expect(workStepLink({ hasJobTab: true, jobStatus: 'scheduled', base, boardWord: 'Work board' })).toEqual({ kind: 'job', href: '/c/c1/d/d1/job', label: 'Open this job' })
  })
  it('falls back to the board without the Job tab (no job, or a person who cannot see it)', () => {
    expect(workStepLink({ hasJobTab: false, jobStatus: null, base, boardWord: 'Work board' })).toEqual({ kind: 'board', href: '/ops', label: 'Go to Work board' })
  })
  it('a cancelled job has no step to open', () => {
    expect(workStepLink({ hasJobTab: true, jobStatus: 'cancelled', base, boardWord: 'Work board' })).toEqual({ kind: 'cancelled' })
  })
})
