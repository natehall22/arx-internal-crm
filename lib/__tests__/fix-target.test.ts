/** @jest-environment node */
/**
 * Every Needs-you fix button lands on the Customer File part where the thing is actually edited. Each problem code is
 * checked end to end: the code's own href -> the old job URL -> the server redirect's Customer File URL -> the tab + block.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

jest.mock('next/navigation', () => ({ redirect: jest.fn() }))
jest.mock('@/lib/auth', () => ({ requireAuth: jest.fn() }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: jest.fn() }))
jest.mock('@/lib/customer-file/customer-access', () => ({ resolveCustomerAccess: jest.fn() }))
jest.mock('@/lib/org-profile', () => ({ loadOrgProfile: jest.fn() }))
jest.mock('@/lib/threads/api', () => ({ canOpenDeal: jest.fn() }))
jest.mock('@/lib/threads/get-thread', () => ({ dealRefsFor: jest.fn(), loadDeal: jest.fn() }))
jest.mock('@/lib/threads/viewer', () => ({ resolveThreadViewer: jest.fn() }))

import { appointmentOutcomeHref, JOB_PROBLEM_TARGETS, jobProblemHref, type JobProblemCode } from '@/lib/data-health'
import { fileTargetUrl } from '@/lib/customer-file/redirects'
import { fixKindForSection, fixTargetQuery, jobFixHref, jobTabForTarget, opportunityFixHref, parseFixTarget } from '@/lib/fix-target'
import { JOB_ANCHOR_TABS } from '@/lib/job-tabs'

/** code -> [anchor, field, the job part that opens]. Written out by hand: it is the spec of where each fix is made. */
const EXPECTED: Record<JobProblemCode, [string | null, string | null, string | null]> = {
  no_signed_contract: ['job-financials-section', 'financial-source', 'money'],
  missing_commission_base: ['job-financials-section', 'financial-source', 'money'],
  commission_base_mismatch: ['job-financials-section', 'financial-source', 'money'],
  sale_amount_mismatch: ['job-financials-section', 'financial-source', 'money'],
  collected_but_short: ['payments-section', null, 'money'],
  paid_not_marked_collected: ['job-status-section', 'collected', null],
  completed_no_costs: ['job-files-workspace-section', null, 'money'],
  no_deal_linked: [null, null, null],
  no_closer: ['payroll-attribution-section', 'closer', 'money'],
  no_setter: ['payroll-attribution-section', 'setter', 'money'],
  self_gen_setter_conflict: ['payroll-attribution-section', 'self-generated', 'money'],
  materials_not_ordered: ['materials-section', null, 'materials'],
  permit_pending: ['job-permit-section', null, 'crews'],
  crew_past_due: ['job-trades', null, 'crews'],
  trade_done_no_photos: ['job-trades', null, 'crews'],
  crews_done_job_open: ['job-status-section', 'complete', null],
  not_installed: ['job-status-section', 'complete', null],
}

describe('Needs-you fix links', () => {
  it('the spec covers every code the map has (and vice versa)', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual(Object.keys(JOB_PROBLEM_TARGETS).sort())
  })

  it.each(Object.keys(EXPECTED) as JobProblemCode[])('%s lands on its Customer File block', (code) => {
    const [anchor, field, part] = EXPECTED[code]
    const href = jobProblemHref('J1', code)
    const [path, query] = href.split('?')
    expect(path).toBe('/ops/jobs/J1')
    const q = new URLSearchParams(query ?? '')
    if (!anchor) {
      expect(query).toBeUndefined() // nothing to land on: the top of the job
      return
    }
    expect(q.get('at')).toBe(anchor)
    expect(q.get('field')).toBe(field)
    // The redirect reads the target from the query and builds the Customer File URL with it.
    const fix = parseFixTarget('job', q.get('at'), q.get('field'))
    expect(fix).toEqual(field ? { anchor, field } : { anchor })
    const url = fileTargetUrl({ customerId: 'C1', dealId: 'D1', tab: 'job', fix })
    expect(url.startsWith('/c/C1/d/D1/job?at=' + anchor)).toBe(true)
    expect(jobTabForTarget(fix)).toBe(part)
  })

  it('no fix link is a #hash (a server redirect cannot see one)', () => {
    for (const code of Object.keys(EXPECTED) as JobProblemCode[]) expect(jobProblemHref('J1', code)).not.toContain('#')
  })

  it('self-generated + different setter lands on the self-generated toggle of the sale-credit card', () => {
    const fix = JOB_PROBLEM_TARGETS.self_gen_setter_conflict
    expect(fix).toEqual({ anchor: 'payroll-attribution-section', field: 'self-generated' })
    expect(JOB_ANCHOR_TABS['payroll-attribution-section']).toBe('money')
  })

  it('every problem produced by evaluateJobHealth uses the helper with its OWN code', () => {
    const src = readFileSync(join(process.cwd(), 'lib/data-health.ts'), 'utf8')
    const re = /code: '([a-z_]+)',[\s\S]*?fixHref: ([^\n]+?),?\n/g
    let n = 0
    for (const m of Array.from(src.matchAll(re))) {
      if (m[1] === 'appointment_no_outcome') continue
      expect(m[2]).toBe(`jobProblemHref(job.id, '${m[1]}')`)
      n++
    }
    expect(n).toBeGreaterThanOrEqual(16)
  })

  it('every anchor named is a real job anchor; every field is a plain word', () => {
    for (const t of Object.values(JOB_PROBLEM_TARGETS)) {
      if (!t) continue
      expect(parseFixTarget('job', t.anchor, t.field)).toEqual(t)
    }
  })
})

describe('appointment outcome links', () => {
  const appt = { id: 'A1', status: 'scheduled', scheduled_for: '2026-12-01T15:00:00Z' }
  it('inspection keeps the feedback page', () => {
    expect(appointmentOutcomeHref({ ...appt, appointment_type: 'inspection', lead_id: 'L1' })).toBe('/appointments/feedback?id=A1&lead_id=L1')
  })
  it('close lands on the deal Close block in the Sales section', () => {
    const href = appointmentOutcomeHref({ ...appt, appointment_type: 'close', opportunity_id: 'O1' })
    expect(href).toBe('/opportunities/O1?at=close-section')
    const fix = parseFixTarget('sales', 'close-section', null)
    expect(fileTargetUrl({ customerId: 'C1', dealId: 'O1', tab: 'sales', fix })).toBe('/c/C1/d/O1/sales?at=close-section')
  })
  it('other types go to the deal / lead as before (no block of their own)', () => {
    expect(appointmentOutcomeHref({ ...appt, appointment_type: 'insurance_call', opportunity_id: 'O1' })).toBe('/opportunities/O1')
    expect(appointmentOutcomeHref({ ...appt, appointment_type: 'insurance_call', lead_id: 'L1' })).toBe('/leads/L1')
  })
})

describe('fix-target helpers', () => {
  it('builds and parses the query', () => {
    expect(fixTargetQuery(null)).toBe('')
    expect(jobFixHref('J', { anchor: 'job-trades' })).toBe('/ops/jobs/J?at=job-trades')
    expect(opportunityFixHref('O', { anchor: 'close-section' })).toBe('/opportunities/O?at=close-section')
    expect(parseFixTarget('job', ['job-trades', 'x'], 'setter')).toEqual({ anchor: 'job-trades', field: 'setter' })
  })
  it('ignores anything that is not a known anchor or a plain field word', () => {
    expect(parseFixTarget('job', 'close-section')).toBeNull() // a sales anchor on a job page
    expect(parseFixTarget('sales', 'job-trades')).toBeNull()
    expect(parseFixTarget('job', '"><script>')).toBeNull()
    expect(parseFixTarget('job', 'constructor')).toBeNull()
    expect(parseFixTarget('job', undefined)).toBeNull()
    expect(parseFixTarget('job', 'job-trades', '"]x')).toEqual({ anchor: 'job-trades' })
  })
  it('only job and sales sections carry targets', () => {
    expect(fixKindForSection('job')).toBe('job')
    expect(fixKindForSection('sales')).toBe('sales')
    expect(fixKindForSection('money')).toBeNull()
  })
  it('the redirect URL keeps the job part and the target', () => {
    expect(fileTargetUrl({ customerId: 'C', dealId: 'D', tab: 'job', jobTab: 'materials', fix: { anchor: 'materials-section' } })).toBe('/c/C/d/D/job/materials?at=materials-section')
    expect(fileTargetUrl({ customerId: 'C', dealId: 'D', tab: 'job' })).toBe('/c/C/d/D/job')
  })
})
