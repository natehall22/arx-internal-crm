/** @jest-environment node */
jest.mock('jspdf', () => jest.requireActual('jspdf/dist/jspdf.node.min.js'))
import { buildPaySheet, jobLineLabel, DEFAULT_PAY_SHEET } from '@/lib/payroll-pay-sheet'
import { buildPersonPaySheetPdf } from '@/lib/pdf/payroll-person-sheet'
import { buildSummaryRows } from '@/lib/pdf/payroll-statement'
import { composeWeek, type PayWeek } from '@/lib/payroll-pay-week'

describe('jobLineLabel', () => {
  it('job number · customer · street only', () => {
    expect(jobLineLabel({ jobNumber: '26-0037', customer: 'Jane Smith', address: '9917 Brigstock Ct, Charlotte, NC 28269, USA' })).toBe('26-0037 · Jane Smith · 9917 Brigstock Ct')
  })
  it('a missing piece is left out: no undefined, no dangling dots', () => {
    expect(jobLineLabel({ jobNumber: '26-0037', address: '9917 Brigstock Ct, Charlotte' })).toBe('26-0037 · 9917 Brigstock Ct')
    expect(jobLineLabel({ jobNumber: null, customer: ' Jane ', address: null })).toBe('Jane')
    expect(jobLineLabel({ jobNumber: '26-0037', customer: '', address: ', Charlotte' })).toBe('26-0037')
    expect(jobLineLabel({})).toBe('')
  })
})

const job = { id: 'j1', job_number: '26-0037', address_text: '9917 Brigstock Ct, Charlotte, NC 28269, USA', commission_comp_base: 10000, customer_name: 'Jane Smith' }
const base = { names: new Map([['u1', { name: 'Nathan Hall', role: 'owner' }]]), hours: [], units: new Map<string, number>(), bonuses: [] }
const row = { job_id: 'j1', user_id: 'u1', participant_role: 'sales_rep', gross_amount: 700, net_amount: 700, comp_plan_snapshot: {} }
const fix = { id: 'a1', userId: 'u1', jobId: 'j1', amount: 50, reason: 'Secret typed reason 6%', kind: 'fix', periodId: 'p1' }
const week = { state: 'approved', period: { payDate: '2026-11-13', weekStart: '2026-11-02', weekEnding: '2026-11-08' } } as unknown as PayWeek
const text = (b: Buffer) => b.toString('latin1')

describe('pay sheet rows and PDF', () => {
  const { people } = composeWeek({ ...base, rows: [row], jobs: new Map([['j1', job]]), adjustments: [fix, { ...fix, id: 'a2', jobId: null, reason: 'Gutter credit' }] })
  const sheet = buildPaySheet(week, people[0], { labels: {}, showMath: false })
  const pdf = (s: typeof sheet) => buildPersonPaySheetPdf(s, { companyName: 'Acme', colors: DEFAULT_PAY_SHEET.colors, logo: null, generatedOn: '2026-11-12' })

  it('every job-tied line (commission and fix) carries the label; a line with no job does not', () => {
    expect(sheet.rows.map((r) => r.job)).toEqual(['26-0037 · Jane Smith · 9917 Brigstock Ct', '26-0037 · Jane Smith · 9917 Brigstock Ct', undefined])
    expect(sheet.total).toBe(people[0].total)
  })
  it('the PDF prints the label and no city/zip; the typed reasons are in the Notes block whatever show math says', () => {
    const t = text(pdf(sheet))
    expect(t).toContain('26-0037')
    expect(t).toContain('Jane Smith')
    expect(t).toContain('9917 Brigstock Ct')
    expect(t).not.toMatch(/Charlotte|28269|USA/)
    expect(sheet.notes).toEqual(['26-0037 · Commission: Secret typed reason 6%', 'Adjustment: Gutter credit'])
    expect(t).toContain('Secret typed reason')
    expect(t).toContain('Gutter credit')
  })
  it('a very long name and street wrap onto more lines instead of being cut off', () => {
    const long = { ...sheet, rows: [{ ...sheet.rows[0], job: `26-0037 · ${'Longname '.repeat(20).trim()} · ${'Streetname '.repeat(12).trim()}` }] }
    const t = text(pdf(long))
    expect(t.match(/Longname/g)?.length).toBeGreaterThan(1)
    expect((t.match(/Streetname/g) ?? []).length).toBeGreaterThan(0)
  })
})

describe('pay statement summary rows', () => {
  const st = (adj: object[]) => ({ totals: { grossCommission: 0, hourlyEarnings: 0, periodUnitEarnings: 0, bonusEarnings: 0, chargebacksApplied: 0 }, adjustments: adj, hourly: null, periodUnits: null }) as never
  const a = { id: 'a1', kind: 'fix', reason: 'Secret typed reason', amount: 50, jobId: 'j1', customer: 'Jane Smith', jobNumber: '26-0037', address: '9917 Brigstock Ct' }
  it('a job fix shows number · customer · street; the typed reason always shows', () => {
    expect(buildSummaryRows(st([a]), { labels: {}, showMath: false })[2].detail).toBe('26-0037 · Jane Smith · 9917 Brigstock Ct — Secret typed reason')
    expect(buildSummaryRows(st([a]), { labels: {}, showMath: true })[2].detail).toBe('26-0037 · Jane Smith · 9917 Brigstock Ct — Secret typed reason')
  })
  it('a fix with no job stays as it was', () => {
    const { jobId, customer, jobNumber, address, ...plain } = a
    void jobId; void customer; void jobNumber; void address
    expect(buildSummaryRows(st([plain]), { labels: {}, showMath: false })[2].detail).toBe('Secret typed reason')
  })
})

describe('pay sheet PDF layout', () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ customer: 'C', address: 'A', job: `26-${i} · ${'Longname '.repeat(i === 29 ? 40 : 1).trim()} · 1 Elm St`, payType: 'Self-Generated Sales Commission', math: i === 29 ? 'x '.repeat(80) : 'm', amount: 12345.67, running: 99999.99 }))
  const sh = { person: 'Nathan Hall', payDate: '2026-11-13', weekStart: '2026-11-02', weekEnding: '2026-11-08', rows, total: 5000, carried: 0, preview: false }
  for (const showMath of [false, true]) {
    it(`a tall last row moves to the next page and TOTAL TO PAY never covers it (math ${showMath ? 'on' : 'off'})`, () => {
      const b = buildPersonPaySheetPdf({ ...sh, showMath }, { companyName: 'Acme', colors: DEFAULT_PAY_SHEET.colors, logo: null, generatedOn: '2026-11-12' })
      const t = text(b)
      expect((t.match(/\/Type \/Page\b/g) ?? []).length).toBeGreaterThan(1)
      // every row's text is on a page, and the total block is after the last row on the last page
      expect(t.lastIndexOf('Longname')).toBeLessThan(t.indexOf('TOTAL TO PAY'))
    })
  }
})
