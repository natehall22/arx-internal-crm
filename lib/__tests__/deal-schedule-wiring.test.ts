import { readFileSync } from 'fs'
import { join } from 'path'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

describe('deal inspection scheduling is wired to the one scheduler', () => {
  it('opportunity page step 1 offers Schedule / Reschedule and keeps Submit results', () => {
    const s = read('app/opportunities/[id]/OpportunityView.tsx')
    expect(s).toContain('DealInspectionActions')
    expect(s).toContain('dealInspectionState')
    expect(s).toContain("'Submit results' : baseInsp ? 'Submit Inspection'")
  })
  it('Customer File Sales tab uses the same component', () => {
    expect(read('components/customer-file/SalesTab.tsx')).toContain('DealInspectionActions')
  })
  it('the modal is the lead one (no second scheduler) and the deal route forwards to the lead route', () => {
    expect(read('components/opportunities/DealInspectionActions.tsx')).toContain("@/components/leads/LeadInspectionScheduleModal")
    const r = read('app/api/opportunities/[id]/schedule-inspection/route.ts')
    expect(r).toContain('/schedule-inspection`')
    expect(r).toContain('ensureDealLead')
    expect(r).toContain('userHasSchedulingCreate')
    expect(r).toContain('dealInViewerScope')
  })
  it('time shown in the company zone, not the browser', () => {
    expect(read('app/opportunities/[id]/OpportunityView.tsx')).toContain('orgTimeZone(orgSettings?.timezone)')
  })
})
