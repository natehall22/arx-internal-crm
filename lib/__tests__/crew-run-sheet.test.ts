import { readFileSync } from 'fs'
import { join } from 'path'

import { toCrewRunSheet, type JobRunSheetData } from '@/lib/job-run-sheet'

const sheet = {
  headsUp: [{ label: 'Septic', body: 'Line 1 ft under grade' }, { label: null, body: '   ' }],
  fields: { scope_of_work: { value: 'Install plant package' } },
  soldScope: { line_items: [{ name: 'Pine straw', quantity: 24, unit: 'bales', unit_price: 9.5, line_total: 228 }, { name: 'Zero', quantity: 0, unit: 'ea', unit_price: 1, line_total: 0 }] },
} as unknown as JobRunSheetData

describe('toCrewRunSheet', () => {
  it('keeps notes and counts and never a price', () => {
    const r = toCrewRunSheet(sheet)!
    expect(r.headsUp).toHaveLength(1)
    expect(r.scope).toEqual([{ name: 'Pine straw', qty: 24, unit: 'bales' }])
    expect(JSON.stringify(r)).not.toMatch(/228|9\.5|price|total/i)
  })
  it('is null when there is nothing to show', () => {
    expect(toCrewRunSheet({ headsUp: [], fields: { scope_of_work: { value: null } }, soldScope: null } as unknown as JobRunSheetData)).toBeNull()
  })
})

describe('sub-facing run sheet access', () => {
  const src = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')
  it('the sub job page builds it only after the assigned-sub query, for the job’s own company', () => {
    const s = src('app/subs/jobs/[id]/page.tsx')
    expect(s.indexOf(".eq('assigned_sub_id', subId)")).toBeGreaterThan(0)
    expect(s.indexOf('buildJobRunSheet(')).toBeGreaterThan(s.indexOf(".eq('assigned_sub_id', subId)"))
    expect(s).toContain('job.org_id')
  })
  it('the crew link page uses the resolved link’s job and company only', () => {
    expect(src('app/crew/[token]/page.tsx')).toContain('buildJobRunSheet(admin, link.ctx.orgId, link.ctx.jobId)')
  })
})
