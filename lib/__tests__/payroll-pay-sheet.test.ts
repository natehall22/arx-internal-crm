/** @jest-environment node */
jest.mock('jspdf', () => jest.requireActual('jspdf/dist/jspdf.node.min.js'))
import { buildPaySheet, paySheetFilename, payTypeLabel, readPaySheetSettings, DEFAULT_PAY_SHEET } from '@/lib/payroll-pay-sheet'
import { buildPersonPaySheetPdf } from '@/lib/pdf/payroll-person-sheet'
import { loadPaySheets, zipSheets } from '@/lib/payroll-pay-sheet-server'
import { composeWeek, type PayWeekPerson } from '@/lib/payroll-pay-week'

const person: PayWeekPerson = {
  userId: 'u1', name: 'Nathan Hall', roleLabel: 'Owner', total: 2005.5, raw: 2005.5, hoursMissing: false,
  lines: [
    { kind: 'Commission', what: '26-0141 · 12 Elm St', math: '$20,000 × 7% closer = $1,400', amount: 1400, jobId: 'j1', participantRole: 'sales_rep', roleKey: 'sales_rep', customer: 'Ashley Gaines', address: '12 Elm St' },
    { kind: 'Commission', what: '26-0150 · 5 Oak Dr', math: '$21,000 × 6% = $1,260', amount: 1260, jobId: 'j2', participantRole: 'self_gen', roleKey: 'self_gen', customer: 'Sam Lee', address: '5 Oak Dr' },
    { kind: 'Commission', what: '26-0150', math: 'm', amount: 0, jobId: 'j2', participantRole: 'setter', roleKey: 'setter' },
    { kind: 'Adjustment', what: 'Advance repaid', math: 'x', amount: -500, adjustmentKind: 'advance_recovery' },
    { kind: 'Adjustment', what: 'Fix', math: 'Gutter credit, 6% back', amount: -154.5, adjustmentKind: 'fix' },
  ],
}
const week = { state: 'approved' as const, period: { payDate: '2026-11-13', weekStart: '2026-11-02', weekEnding: '2026-11-08' } } as unknown as import('@/lib/payroll-pay-week').PayWeek

describe('pay sheet model (golden)', () => {
  it('plain words, no math by default, running total, zero lines dropped', () => {
    const s = buildPaySheet(week, person, { labels: {}, showMath: false })
    expect(s).toEqual({
      person: 'Nathan Hall', payDate: '2026-11-13', weekStart: '2026-11-02', weekEnding: '2026-11-08', total: 2005.5, carried: 0, preview: false, showMath: false,
      rows: [
        { customer: 'Ashley Gaines', address: '12 Elm St', job: 'Ashley Gaines · 12 Elm St', payType: 'Sales Commission', amount: 1400, running: 1400 },
        { customer: 'Sam Lee', address: '5 Oak Dr', job: 'Sam Lee · 5 Oak Dr', payType: 'Self-Generated Sales Commission', amount: 1260, running: 2660 },
        { customer: 'Advance repaid', address: '', payType: 'Advance Repaid', amount: -500, running: 2160 },
        { customer: 'Correction', address: '', payType: 'Correction', amount: -154.5, running: 2005.5 },
      ],
      // adjustment reasons print always (Nathan, 2026-12-03); the advance line is a system line and has none
      notes: ['Correction: Gutter credit, 6% back'],
    })
  })
  it('a company label wins; math only when switched on; an open week is a preview', () => {
    const s = buildPaySheet({ ...week, state: 'draft' }, person, { labels: { sales_rep: 'Ownership Draw' }, showMath: true })
    expect(s.preview).toBe(true)
    expect(s.rows[0]).toMatchObject({ payType: 'Ownership Draw', math: '$20,000 × 7% closer = $1,400' })
    expect(payTypeLabel(person.lines[0], {})).toBe('Sales Commission')
  })
  it('a negative check says what is carried; settings read tolerantly', () => {
    expect(buildPaySheet(week, { ...person, raw: -40, total: 0, lines: [] }, { labels: {}, showMath: false }).carried).toBe(40)
    expect(readPaySheetSettings({ paySheet: { colors: { primary: 'red', accent: '#AE9346' }, showMath: 'yes', labels: { setter: ' Setter Pay ', 'bad key!': 'x' } } })).toEqual({
      colors: { ...DEFAULT_PAY_SHEET.colors, accent: '#AE9346' }, showMath: false, labels: { setter: 'Setter Pay' },
    })
  })
  it('file names', () => {
    expect(paySheetFilename('Nathan Hall', '2026-11-13')).toBe('Nathan_Hall_Pay_Sheet_2026-11-13.pdf')
    expect(paySheetFilename("Mary-Ann O'Neil Jr.", '2026-11-13')).toBe('Mary_Ann_O_Neil_Jr_Pay_Sheet_2026-11-13.pdf')
  })
})

describe('pay sheet PDF', () => {
  const colors = DEFAULT_PAY_SHEET.colors
  const text = (b: Buffer) => b.toString('latin1')
  it('is landscape letter; a preview carries the mark and the date, an approved sheet neither', () => {
    const approved = buildPersonPaySheetPdf(buildPaySheet(week, person, { labels: {}, showMath: false }), { companyName: 'Acme Exteriors', colors, logo: null, generatedOn: '2026-11-12' })
    const preview = buildPersonPaySheetPdf(buildPaySheet({ ...week, state: 'draft' }, person, { labels: {}, showMath: false }), { companyName: 'Acme Exteriors', colors, logo: null, generatedOn: '2026-11-12' })
    expect(text(approved).startsWith('%PDF')).toBe(true)
    expect(text(approved)).toMatch(/MediaBox \[0 0 792\.? 612\.?\]/)
    expect(text(approved)).toContain('Acme Exteriors')
    expect(text(approved)).toContain('Self-Generated')
    expect(text(approved)).toContain('TOTAL TO PAY')
    expect(text(approved)).not.toContain('PREVIEW')
    expect(text(approved)).not.toMatch(/7%/) // commission math stays show-math-only
    expect(text(approved)).toContain('Gutter credit') // adjustment reasons are always in the Notes
    expect(text(preview)).toContain('PREVIEW - not final')
    expect(text(preview)).toContain('Preview made Nov 12, 2026')
  })
  it('the same sheet makes the same bytes; a long list adds pages', () => {
    const s = buildPaySheet(week, person, { labels: {}, showMath: false })
    const a = buildPersonPaySheetPdf(s, { companyName: 'Acme', colors, logo: null, generatedOn: '2026-11-12' })
    expect(text(a).replace(/\/ID \[[^\]]*\]/, '')).toBe(text(buildPersonPaySheetPdf(s, { companyName: 'Acme', colors, logo: null, generatedOn: '2026-11-12' })).replace(/\/ID \[[^\]]*\]/, ''))
    const many = { ...s, rows: Array.from({ length: 40 }, (_, i) => ({ customer: `C${i}`, address: 'A', payType: 'Sales Commission', amount: 10, running: 10 * (i + 1) })) }
    expect((text(buildPersonPaySheetPdf(many, { companyName: 'Acme', colors, logo: null, generatedOn: '2026-11-12' })).match(/\/Type \/Page\b/g) ?? []).length).toBeGreaterThan(1)
  })
  it('zip: two people with one name do not overwrite each other', () => {
    const z = zipSheets([{ filename: 'A_Pay_Sheet_2026-11-13.pdf', pdf: Buffer.from('1') }, { filename: 'A_Pay_Sheet_2026-11-13.pdf', pdf: Buffer.from('2') }])
    expect(Buffer.from(z).toString('latin1')).toContain('A_Pay_Sheet_2026-11-13_2.pdf')
  })
})

describe('logo fit and preview date', () => {
  it('Preview made is the company day: 7:56 PM Eastern on Dec 2 is Dec 2, not Dec 3', async () => {
    const admin = {
      from: (table: string) => ({
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: table === 'orgs' ? { timezone: 'America/New_York', settings: {}, name: 'Acme' } : null }) }) }),
      }),
    } as never
    const now = new Date('2026-12-03T00:56:00Z') // 7:56 PM EST Dec 2 (UTC is already Dec 3)
    const bundle = await loadPaySheets(admin, 'org-1', { ...week, state: 'draft', people: [person] } as never, { now })
    expect(bundle.generatedOn).toBe('2026-12-02')
    const pdf = buildPersonPaySheetPdf(bundle.entries[0].sheet, { companyName: 'Acme', colors: DEFAULT_PAY_SHEET.colors, logo: null, generatedOn: bundle.generatedOn })
    expect(pdf.toString('latin1')).toContain('Preview made Dec 2, 2026')
  })
  it('draws a real PNG logo (wide) without error and the PDF carries the image', () => {
    const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAABCAIAAAB2XpiaAAAAC0lEQVR4nGNgQAIAAA0AATBGj/4AAAAASUVORK5CYII=', 'base64')) // 4x1
    const pdf = buildPersonPaySheetPdf(buildPaySheet(week, person, { labels: {}, showMath: false }), { companyName: 'Acme', colors: DEFAULT_PAY_SHEET.colors, logo: { data: png, format: 'PNG' }, generatedOn: '2026-12-02' })
    expect(pdf.toString('latin1')).toContain('/Subtype /Image')
  })
  it('a logo that cannot be decoded leaves no chip and the name at the left edge', () => {
    const pdf = buildPersonPaySheetPdf(buildPaySheet(week, person, { labels: {}, showMath: false }), { companyName: 'Acme', colors: DEFAULT_PAY_SHEET.colors, logo: { data: new Uint8Array([1, 2, 3]), format: 'PNG' }, generatedOn: '2026-12-02' })
    expect(pdf.toString('latin1')).not.toContain('/Subtype /Image')
  })
})

describe('adjustment lines are never blank', () => {
  const job = { id: 'j26', job_number: '26-0050', address_text: '172 S Smallwood Pl, Concord, NC 28027', commission_comp_base: 10000, customer_name: 'Carann Brown' }
  const base = { names: new Map([['u1', { name: 'Nathan Hall', role: 'owner' }]]), hours: [], units: new Map<string, number>(), bonuses: [] }
  const commissionRow = { job_id: 'jb', user_id: 'u1', participant_role: 'sales_rep', gross_amount: 700, net_amount: 700, comp_plan_snapshot: {} }
  const jobs = new Map([['jb', { id: 'jb', job_number: '26-0044', address_text: '9 Brigstock Ln, Kannapolis, NC', commission_comp_base: 10000, customer_name: 'Brigstock Homes' }], ['j26', job]])
  const reason = 'One-off: Carann Brown 26-0050, closer 7% + setter 6% = $1,300'
  const adj = (over: object) => ({ id: 'a1', userId: 'u1', jobId: null, amount: 315.45, reason, kind: 'fix', periodId: 'p1', ...over })
  const settings = { labels: {}, showMath: false }

  it('an adjustment tied to a job shows that job\'s customer and street, not the row above it', () => {
    const { people } = composeWeek({ ...base, rows: [commissionRow], jobs, adjustments: [adj({ jobId: 'j26' })] })
    const sheet = buildPaySheet(week, people[0], settings)
    expect(sheet.rows[0]).toMatchObject({ customer: 'Brigstock Homes', address: '9 Brigstock Ln', payType: 'Sales Commission' })
    expect(sheet.rows[1]).toMatchObject({ customer: 'Carann Brown', address: '172 S Smallwood Pl', payType: 'Commission', amount: 315.45 })
  })
  it('an adjustment with no job shows only its pay type unless math is on (then a short reason, no rates); negative is a Correction', () => {
    const { people } = composeWeek({ ...base, rows: [commissionRow], jobs, adjustments: [adj({}), adj({ id: 'a2', amount: -20, reason: 'Duplicate line, took twice' })] })
    const rows = buildPaySheet(week, people[0], settings).rows
    expect(rows[1]).toMatchObject({ customer: 'Adjustment', address: '', payType: 'Adjustment' })
    expect(rows[2]).toMatchObject({ customer: 'Correction', payType: 'Correction' })
    expect(JSON.stringify(rows)).not.toMatch(/Carann|Duplicate|7%|6%|\$/)
    const math = buildPaySheet(week, people[0], { labels: {}, showMath: true }).rows
    expect(math[1].customer).toBe('Carann Brown 26-0050')
    expect(math[2].customer).toBe('Duplicate line')
  })
  it('a job that cannot be found falls back to the reason; a company label still wins', () => {
    const { people } = composeWeek({ ...base, rows: [], jobs: new Map(), adjustments: [adj({ jobId: 'gone', amount: -5 })] })
    expect(buildPaySheet(week, people[0], { labels: { fix: 'Fix-up' }, showMath: false }).rows[0]).toMatchObject({ customer: 'Fix-up', payType: 'Fix-up' })
  })
  it('pay type: a fix tied to a job is Commission; with no job Adjustment, or Correction when negative', () => {
    const { people } = composeWeek({ ...base, rows: [], jobs, adjustments: [adj({ jobId: 'j26' }), adj({ id: 'a2', jobId: 'j26', amount: -10 }), adj({ id: 'a3' }), adj({ id: 'a4', amount: -10 })] })
    expect(buildPaySheet(week, people[0], settings).rows.map((r) => r.payType)).toEqual(['Commission', 'Withholding', 'Adjustment', 'Correction'])
  })
  it('totals and running totals do not change: the customer and address are only labels', () => {
    const lines = (jobMap: typeof jobs) => composeWeek({ ...base, rows: [commissionRow], jobs: jobMap, adjustments: [adj({ jobId: 'j26' })] }).people[0]
    const withJob = lines(jobs)
    const withoutJob = lines(new Map([['jb', jobs.get('jb')!]]))
    expect(withJob.raw).toBe(1015.45)
    expect(withJob.raw).toBe(withoutJob.raw)
    const a = buildPaySheet(week, withJob, settings)
    const b = buildPaySheet(week, withoutJob, settings)
    expect(a.rows.map((r) => [r.amount, r.running])).toEqual(b.rows.map((r) => [r.amount, r.running]))
    expect(a.total).toBe(b.total)
  })
})

describe('Notes block', () => {
  const w = { state: 'approved' as const, period: { payDate: '2026-12-04', weekStart: '2026-11-23', weekEnding: '2026-11-29' } } as unknown as import('@/lib/payroll-pay-week').PayWeek
  const p: PayWeekPerson = { userId: 'u', name: 'N', roleLabel: '', total: 0, raw: 0, hoursMissing: false, lines: [
    { kind: 'Commission', what: 'x', math: '$1 × 7%', amount: 100, jobId: 'a', jobNumber: '26-0037', participantRole: 'sales_rep', roleKey: 'sales_rep', customer: 'Jane', address: '1 Elm St' },
    { kind: 'Adjustment', what: 'Fix', math: 'job ran negative, split evenly', amount: -226.02, jobId: 'a', jobNumber: '26-0037', adjustmentKind: 'fix', customer: 'Jane', address: '1 Elm St' },
    { kind: 'Adjustment', what: 'Fix', math: '   ', amount: 5, adjustmentKind: 'fix' },
    { kind: 'Adjustment', what: 'Advance', math: 'Repaying advance $500', amount: -50, adjustmentKind: 'advance_recovery' },
  ] }
  it('one line per fix with a typed reason, with or without show math; commission math and system lines never', () => {
    for (const showMath of [false, true]) {
      const s = buildPaySheet(w, p, { labels: {}, showMath })
      expect(s.notes).toEqual(['26-0037 · Withholding: job ran negative, split evenly'])
    }
  })
  it('no reasons = no notes key; the PDF draws the notes and the total box on one page', () => {
    const none = buildPaySheet(w, { ...p, lines: [p.lines[0]] }, { labels: {}, showMath: false })
    expect('notes' in none).toBe(false)
    const pdf = buildPersonPaySheetPdf(buildPaySheet(w, p, { labels: {}, showMath: false }), { companyName: 'Acme', colors: DEFAULT_PAY_SHEET.colors, logo: null, generatedOn: '2026-12-03' }).toString('latin1')
    expect(pdf).toContain('Notes')
    expect(pdf).toContain('job ran negative')
    expect((pdf.match(/\/Type \/Page\b/g) ?? []).length).toBe(1)
  })
  it('long notes flow to a continued page', () => {
    const s = { ...buildPaySheet(w, p, { labels: {}, showMath: false }), notes: Array.from({ length: 80 }, (_, i) => `26-00${i} · Withholding: ${'long reason '.repeat(12)}`) }
    const pdf = buildPersonPaySheetPdf(s, { companyName: 'Acme', colors: DEFAULT_PAY_SHEET.colors, logo: null, generatedOn: '2026-12-03' }).toString('latin1')
    expect(pdf).toContain('Notes \\(continued\\)') // jsPDF escapes parentheses
  })
})
