/** @jest-environment node */
jest.mock('jspdf', () => jest.requireActual('jspdf/dist/jspdf.node.min.js'))
import { jsPDF } from 'jspdf'
import { adjustmentReasonVisible, buildPaySheet, DEFAULT_PAY_SHEET, isTypedAdjustmentKind, type PaySheet } from '@/lib/payroll-pay-sheet'
import { pdfSafe, sanitizeDocText } from '@/lib/pdf/pdf-text'
import { buildPersonPaySheetPdf } from '@/lib/pdf/payroll-person-sheet'
import { buildSummaryRows, buildPayrollStatementPdfBuffer } from '@/lib/pdf/payroll-statement'
import { redactStatementReasons } from '@/lib/payroll-statement'
import { resolveOrgBrand } from '@/lib/org-brand'

describe('commission_change is math: show-math-only', () => {
  it('the one predicate and the Notes test agree', () => {
    for (const k of ['weekly_minimum', 'commission_change']) {
      expect(isTypedAdjustmentKind(k)).toBe(false)
      expect(adjustmentReasonVisible(k, false)).toBe(false)
      expect(adjustmentReasonVisible(k, true)).toBe(true)
    }
    expect(adjustmentReasonVisible('fix', false)).toBe(true)
    expect(adjustmentReasonVisible('advance_recovery', false)).toBe(true)
  })
  const week = { state: 'approved', period: { payDate: '2026-12-04', weekStart: '2026-11-23', weekEnding: '2026-11-29' } } as never
  const reason = 'paid base $18,000 → $16,500 × 7% = -$105'
  const person = { userId: 'u', name: 'N', roleLabel: '', total: 0, raw: 0, hoursMissing: false, lines: [{ kind: 'Adjustment', what: 'Fix', math: reason, amount: -105, jobId: 'a', jobNumber: '26-0037', adjustmentKind: 'commission_change', customer: 'Jane', address: '1 Elm St' }] }
  it('no Note, no statement detail, redacted for employees unless show math is on', () => {
    expect(buildPaySheet(week, person as never, { labels: {}, showMath: false }).notes).toBeUndefined()
    expect(buildPaySheet(week, person as never, { labels: {}, showMath: true }).notes).toBeUndefined() // Notes are typed reasons only; math rides in the row's How column
    const st = { totals: { grossCommission: 0, hourlyEarnings: 0, periodUnitEarnings: 0, bonusEarnings: 0, chargebacksApplied: 0 }, adjustments: [{ id: '1', kind: 'commission_change', reason, amount: -105, jobId: 'a', customer: 'Jane', jobNumber: '26-0037' }], chargebacks: [], hourly: null, periodUnits: null } as never
    expect(buildSummaryRows(st, { labels: {}, showMath: false })[2].detail).toBe('26-0037 · Jane')
    expect(buildSummaryRows(st, { labels: {}, showMath: true })[2].detail).toContain('paid base')
    expect((redactStatementReasons(st, false).adjustments ?? [])[0].reason).toBe('')
  })
})

describe('PDF text sanitizer', () => {
  it('maps arrows and other non-WinAnsi characters; keeps WinAnsi ones', () => {
    expect(pdfSafe('$18,000 → $16,500 ← x ≥ 1 ≈ 2 − 3')).toBe('$18,000 -> $16,500 <- x >= 1 ~ 2 - 3')
    expect(pdfSafe('Jane · Smith × 7% — “ok” … é ñ')).toBe('Jane · Smith × 7% — “ok” … é ñ')
    expect(pdfSafe('日本 ✓')).toBe('?? ?')
    // outside Windows-1252 only: fold accents, map stroke letters, tab -> space; é / ñ are already in the set and stay
    expect(pdfSafe('Łukasz Nguyễn')).toBe('Lukasz Nguyen')
    expect(pdfSafe('Đạt łódź ı Ħħ\tx')).toBe('Dat lódz i Hh x')
    expect(pdfSafe('José Ñandú')).toBe('José Ñandú')
  })
  it('a doc made safe draws, wraps and measures the clean text', () => {
    const doc = sanitizeDocText(new jsPDF())
    doc.text('a → b', 10, 10)
    expect(doc.splitTextToSize('a → b', 200)).toEqual(['a -> b'])
    expect(doc.getTextWidth('→')).toBe(doc.getTextWidth('->'))
    expect(Buffer.from(doc.output('arraybuffer')).toString('latin1')).toContain('a -> b')
  })
  it('both pay PDFs print the arrow as "->"', () => {
    const sheet: PaySheet = { person: 'N', payDate: '2026-12-04', weekStart: '2026-11-23', weekEnding: '2026-11-29', rows: [], total: 0, carried: 0, preview: false, showMath: false, notes: ['26-0037 · Withholding: base $1 → $2'] }
    const a = buildPersonPaySheetPdf(sheet, { companyName: 'Acme', colors: DEFAULT_PAY_SHEET.colors, logo: null, generatedOn: '2026-12-03' }).toString('latin1')
    expect(a).toContain('base $1 -> $2')
    expect(a).not.toContain('→')
    const st = { rep: { name: 'Łukasz Nguyễn' }, period: { label: 'w', payDate: '2026-12-04', status: 'locked' }, totals: { grossCommission: 0, hourlyEarnings: 0, periodUnitEarnings: 0, bonusEarnings: 0, chargebacksApplied: 0, netPayout: 0, hasDeficit: false, adjustments: 5 }, adjustments: [{ id: '1', kind: 'fix', reason: 'base $1 → $2', amount: 5 }], chargebacks: [], hourly: null, periodUnits: null, deals: [], bonuses: [] } as never
    const names = buildPersonPaySheetPdf({ ...sheet, person: 'Łukasz Nguyễn', notes: ['26-0037 · Fix: for Łukasz Nguyễn'] }, { companyName: 'Acme', colors: DEFAULT_PAY_SHEET.colors, logo: null, generatedOn: '2026-12-03' }).toString('latin1')
    expect(names).toContain('Lukasz Nguyen')
    expect(names).not.toContain('?ukasz')
    const b = buildPayrollStatementPdfBuffer(st, { brand: resolveOrgBrand({ name: 'Acme', original_brand: false }) as never }).toString('latin1')
    expect(b).toContain('base $1 -> $2')
    expect(b).toContain('Lukasz Nguyen')
  })
})

describe('pdfSafe decomposed accents', () => {
  it('prints a decomposed name as its composed form', () => {
    const { pdfSafe } = require('@/lib/pdf/pdf-text')
    expect(pdfSafe('Jose\u0301 Pen\u0303a')).toBe('José Peña')
    expect(pdfSafe('Nguye\u0302\u0303n')).toBe('Nguyen')
  })
})
