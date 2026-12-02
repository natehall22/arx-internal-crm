import { JOB_STATUSES } from '@/lib/job-status'
import { stageOf, stageStrip } from '@/lib/ops-stages'

const jobs = (...s: Array<[string, boolean?]>) => s.map(([status, stuck]) => ({ status, catch_up: stuck === undefined ? null : { stuck } }))

describe('work board stage strip', () => {
  it.each([true, false])('every open job is in exactly one stage (materials step %s)', (materialsOn) => {
    const all = [...JOB_STATUSES, 'legacy_thing', 'sold', 'sold', 'materials'].map((status) => ({ status }))
    const strip = stageStrip(all, { materialsOn, catchUpOn: false })
    const open = all.filter((j) => j.status !== 'collected' && j.status !== 'cancelled')
    expect(strip.reduce((n, t) => n + t.count, 0)).toBe(open.length)
    for (const j of open) expect(strip.filter((t) => t.key === stageOf(j.status, materialsOn))).toHaveLength(1)
  })

  it('a materials-stage job waits in Sold when the step is off (nothing disappears)', () => {
    const strip = stageStrip(jobs(['materials'], ['sold']), { materialsOn: false, catchUpOn: false })
    expect(strip.find((t) => t.key === 'sold')?.count).toBe(2)
    expect(strip.some((t) => t.key === 'materials')).toBe(false)
  })

  it('collected and cancelled are not open; on hold and an unknown status each get a tile only when used', () => {
    expect(stageStrip(jobs(['collected'], ['cancelled'], ['sold']), { materialsOn: true, catchUpOn: false }).map((t) => t.key)).toEqual(['sold', 'materials', 'scheduled', 'in_progress', 'complete'])
    expect(stageStrip(jobs(['on_hold'], ['weird']), { materialsOn: true, catchUpOn: false }).filter((t) => t.count > 0).map((t) => t.key)).toEqual(['on_hold', 'other'])
  })

  it('stuck counts per stage; unknown (off / failed) is null, never 0', () => {
    const j = jobs(['sold', true], ['sold', false], ['scheduled', true], ['complete'])
    const on = stageStrip(j, { materialsOn: true, catchUpOn: true })
    expect(on.map((t) => [t.key, t.stuck])).toEqual([['sold', 1], ['materials', 0], ['scheduled', 1], ['in_progress', 0], ['complete', 0]])
    expect(stageStrip(j, { materialsOn: true, catchUpOn: false }).every((t) => t.stuck === null)).toBe(true)
    expect(stageStrip(j, { materialsOn: true, catchUpOn: true, catchUpFailed: true }).every((t) => t.stuck === null)).toBe(true)
  })
})
