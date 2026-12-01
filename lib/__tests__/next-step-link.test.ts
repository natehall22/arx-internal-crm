import { workStepLink } from '@/lib/customer-file/next-step'

describe('workStepLink', () => {
  it('opens this deal\'s job when there is one the person may open', () => {
    expect(workStepLink({ jobId: 'j1', canOpenJob: true, boardWord: 'Work board' })).toEqual({ href: '/ops/jobs/j1', label: 'Open this job' })
  })
  it('falls back to the board with no job', () => {
    expect(workStepLink({ jobId: null, canOpenJob: true, boardWord: 'Work board' })).toEqual({ href: '/ops', label: 'Go to Work board' })
  })
  it('falls back to the board when the person cannot open jobs', () => {
    expect(workStepLink({ jobId: 'j1', canOpenJob: false, boardWord: 'Jobs' })).toEqual({ href: '/ops', label: 'Go to Jobs' })
  })
})
