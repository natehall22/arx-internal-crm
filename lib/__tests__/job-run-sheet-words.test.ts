import { runSheetRunningBox } from '@/lib/job-run-sheet'
import { resolveOrgProfile, t } from '@/lib/org-profile'

const roof = resolveOrgProfile({})
const lawn = resolveOrgProfile({ profile: { id: 'lawn_landscape', version: 14 } })

describe('run sheet box words', () => {
  it('ARX keeps today\'s words', () => {
    expect(t(roof, 'customerLabel')).toBe('Homeowner')
    expect(runSheetRunningBox(roof, null, null)).toEqual({ label: 'Subcontractor', name: 'Unassigned' })
    expect(runSheetRunningBox(roof, { name: 'Crew A' }, null)).toEqual({ label: 'Crew', name: 'Crew A' })
    expect(runSheetRunningBox(roof, null, { company_name: 'Sub Co', tracks_time: false })).toEqual({ label: 'Subcontractor', name: 'Sub Co' })
    expect(runSheetRunningBox(roof, null, { company_name: 'Own', tracks_time: true }).label).toBe('Crew')
  })
  it('lawn: Customer box, own crew shows as Crew', () => {
    expect(t(lawn, 'customerLabel')).toBe('Customer')
    expect(runSheetRunningBox(lawn, null, { company_name: 'Precision Crew 1', tracks_time: true })).toEqual({ label: 'Crew', name: 'Precision Crew 1' })
    expect(runSheetRunningBox(lawn, null, { company_name: 'Outside Co', tracks_time: false }).label).toBe('Crew')
  })
  it('lawn: unassigned', () => {
    expect(runSheetRunningBox(lawn, null, null)).toEqual({ label: 'Crew', name: 'Not assigned yet' })
  })
})
