import { JOB_STATUSES } from '@/lib/job-status'
import { jobStage, stageOf } from '@/lib/ops-stages'

describe('the one stage rule (old column board)', () => {
  it.each([true, false])('every open job is in exactly one stage (materials step %s)', (materialsOn) => {
    const all = [...JOB_STATUSES, 'legacy_thing', 'sold', 'sold', 'materials'].map((status) => ({ status }))
    for (const j of all) {
      const stage = jobStage(j, materialsOn)
      expect(typeof stage).toBe('string')
      expect(stage).toBe(stageOf(j.status, materialsOn))
    }
  })

  it('a materials-stage job waits in Sold when the step is off (nothing disappears)', () => {
    expect(stageOf('materials', false)).toBe('sold')
    expect(jobStage({ status: 'materials', needs_materials: false }, true)).toBe('sold')
  })

  it('on hold and an unknown status each have a stage of their own, never dropped', () => {
    expect(stageOf('on_hold', true)).toBe('on_hold')
    expect(stageOf('weird', true)).toBe('other')
  })
})
