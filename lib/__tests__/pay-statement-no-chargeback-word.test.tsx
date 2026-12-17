/** @jest-environment node */
/**
 * Nathan 2026-12-17 (legal): reps and staff never READ the word "chargeback" on a pay statement — the PDF, the email or the
 * /commissions/statement screen say "Commission adjustment(s)" / "Advance recovered", and "Commission advance" for commission.
 * Code names (chargebacks, chargebacksApplied, payroll_chargebacks) stay. This fails if the word comes back in rep-facing text.
 */
jest.mock('jspdf', () => jest.requireActual('jspdf/dist/jspdf.node.min.js'))
import { renderToStaticMarkup } from 'react-dom/server'
import * as zlib from 'zlib'
import PayrollStatementView from '@/components/payroll/PayrollStatementView'
import { buildPayrollStatementPdfBuffer, buildSummaryRows } from '@/lib/pdf/payroll-statement'
import { buildPayrollStatementEmailHtml, buildPayrollStatementEmailSubject } from '@/lib/payroll-statement-email'
import { resolveOrgBrand } from '@/lib/org-brand'
import { DEFAULT_PAY_SHEET } from '@/lib/payroll-pay-sheet'
import { emptyWeek, fullWeek, manyWeek } from '@/lib/__tests__/fixtures/pay-statement-detail'
import type { PayrollStatementPayload } from '@/lib/payroll-statement'

const BRAND = resolveOrgBrand({ name: 'Summit Roofing & Siding', phone: '555-010-0199', email: 'office@summit.example', address: '9 Pine Rd' })
/** Every week shape, including a deficit (its alert has its own sentence) and a chargeback with no job and no reason. */
const deficit = (): PayrollStatementPayload => {
  const s = fullWeek()
  s.chargebacks.push({ chargebackId: 'c2', appliedAmount: 5000, reason: null, jobId: null })
  s.totals.chargebacksApplied += 5000
  s.totals.netPayout -= 5000
  s.totals.hasDeficit = true
  return s
}
const weeks = { full: fullWeek, empty: emptyWeek, many: manyWeek, deficit }

/** The text drawn in a jsPDF buffer: inflate each content stream and pull the strings out of its text operators. */
function pdfText(buf: Buffer): string {
  const raw = buf.toString('latin1')
  const out: string[] = []
  const re = /stream\r?\n([\s\S]*?)\r?\nendstream/g
  let m: RegExpExecArray | null
  while ((m = re.exec(raw))) {
    let body = m[1]
    try {
      body = zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1')
    } catch {
      /* not compressed */
    }
    for (const t of Array.from(body.matchAll(/\((.*?)\)\s*Tj/g))) out.push(t[1])
  }
  return out.join('\n')
}

describe('no "chargeback" in rep-facing pay statement text', () => {
  for (const [name, make] of Object.entries(weeks)) {
    for (const showMath of [false, true]) {
      it(`${name} week, show math ${showMath ? 'on' : 'off'}: PDF, email and screen`, () => {
        const s = make()
        const look = { ...DEFAULT_PAY_SHEET, showMath, logo: null }
        const pdf = pdfText(buildPayrollStatementPdfBuffer(s, { brand: BRAND, look, statementUrl: 'https://crm.summit.example/commissions/statement/p-1213' }))
        expect(pdf).toContain('Commission advance') // the reader really reads the PDF
        expect(pdf).not.toMatch(/chargeback/i)
        const email = buildPayrollStatementEmailHtml({ recipientName: 'Taylor', statement: s, statementUrl: 'https://crm.summit.example/x', pdfAttached: true, showMath })
        expect(email).toContain('Commission adjustments')
        expect(email).not.toMatch(/chargeback/i)
        expect(buildPayrollStatementEmailSubject(s)).not.toMatch(/chargeback/i)
        for (const r of buildSummaryRows(s, look)) expect(`${r.label} ${r.detail ?? ''}`).not.toMatch(/chargeback/i)
        const screen = renderToStaticMarkup(<PayrollStatementView statement={s} />)
        expect(screen).toContain('Commission advance')
        expect(screen.replace(/<[^>]+>/g, ' ')).not.toMatch(/chargeback/i)
      })
    }
  }
})
