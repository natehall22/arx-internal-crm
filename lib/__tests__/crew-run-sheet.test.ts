import { readFileSync } from 'fs'
import { join } from 'path'

import { toCrewRunSheet, type JobRunSheetData } from '@/lib/job-run-sheet'

const sheet = {
  headsUp: [{ label: 'Septic', body: 'Line 1 ft under grade' }, { label: null, body: '   ' }],
  fields: { scope_of_work: { value: 'Install plant package' } },
  soldScope: { line_items: [
    { name: 'Pine straw', quantity: 24, unit: 'bales', unit_price: 9.5, line_total: 228, is_adder: false },
    { name: 'Zero', quantity: 0, unit: 'ea', unit_price: 1, line_total: 0, is_adder: false },
    { name: 'Gutters - $1,395', quantity: 1, unit: 'ea', unit_price: 1395, line_total: 1395, is_adder: true },
    { name: 'Senior discount 10 percent', quantity: 10, unit: 'percent', unit_price: 0, line_total: 0, is_adder: true },
    { name: 'Better pricing', quantity: 1, unit: 'ea', unit_price: 0, line_total: 0, is_adder: true },
    { name: 'Senior discount', quantity: 1, unit: 'ea', unit_price: -150, line_total: -150, is_adder: true },
    { name: 'Spring special 10% off', quantity: 1, unit: 'ea', unit_price: 0, line_total: 0, is_adder: false },
    { name: 'Hedge trim visit', quantity: 1, unit: 'ea', unit_price: 0, line_total: 0, is_adder: false },
    { name: 'Install labor', quantity: 8, unit: 'hr', unit_price: 50, line_total: 400, is_adder: true, is_labor: true },
  ] },
} as unknown as JobRunSheetData

describe('toCrewRunSheet', () => {
  it('keeps notes and counts and never a price', () => {
    const r = toCrewRunSheet(sheet)!
    expect(r.headsUp).toHaveLength(1)
    expect(r.scope.map((x) => x.name)).toEqual(['Pine straw', 'Gutters', 'Hedge trim visit'])
    expect(r.scope[0].count).toMatch(/^24 /)
    expect(JSON.stringify(r)).not.toMatch(/\$|1,395|228|9\.5|price|total|discount|labor/i)
  })
  it('strips "% off" from notes', () => {
    const r = toCrewRunSheet({ ...sheet, headsUp: [{ label: null, body: 'Gate code 4421 - 10% off for the builder' }] } as unknown as JobRunSheetData)!
    expect(r.headsUp[0].body).toBe('Gate code 4421 for the builder')
  })
  it('is null when there is nothing to show', () => {
    expect(toCrewRunSheet({ headsUp: [], fields: { scope_of_work: { value: null } }, soldScope: null } as unknown as JobRunSheetData)).toBeNull()
  })
})

describe('sub-facing run sheet access', () => {
  const src = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')
  it('the sub job page builds it only after the assigned-sub query, for the job’s own company', () => {
    // The assigned-sub query moved into lib/sub-portal.ts (2026-12-22): the page builds the sheet only after it answered 'ok'.
    expect(src('lib/sub-portal.ts')).toContain(".eq('assigned_sub_id', sub.subId)")
    const s = src('app/subs/jobs/[id]/page.tsx')
    expect(s.indexOf('buildJobRunSheet(')).toBeGreaterThan(s.indexOf("r.kind === 'finished'"))
    expect(s).toContain('buildJobRunSheet(admin, sub.orgId, r.job.id)')
  })
  it('the crew link page uses the resolved link’s job and company only', () => {
    expect(src('app/crew/[token]/page.tsx')).toContain('buildJobRunSheet(admin, link.ctx.orgId, link.ctx.jobId)')
  })
})
