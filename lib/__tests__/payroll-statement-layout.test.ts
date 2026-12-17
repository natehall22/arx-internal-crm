/** @jest-environment node */
/**
 * The pay statement summary PDF: landscape like the pay sheet, every block measured from its wrapped text and placed top-down, so nothing
 * overlaps whatever the text length; fixes in the pay sheet's words; the office's typed reason only with "show math"; the company's colors.
 * jsPDF is wrapped here only to RECORD what is drawn (the real library still lays the page out).
 */
type Call = { op: string; page: number; [k: string]: unknown }
jest.mock('jspdf', () => {
  const real = jest.requireActual('jspdf/dist/jspdf.node.min.js')
  const calls: Call[] = []
  ;(globalThis as unknown as { __calls: Call[] }).__calls = calls
  function Rec(this: unknown, ...args: unknown[]) {
    const d = new real.jsPDF(...args)
    const page = () => d.getCurrentPageInfo().pageNumber as number
    const wrap = (name: string, rec: (a: unknown[]) => Record<string, unknown>) => {
      const orig = d[name].bind(d)
      d[name] = (...a: unknown[]) => {
        calls.push({ op: name, page: page(), ...rec(a) })
        return orig(...a)
      }
    }
    wrap('text', (a) => {
      const lines = Array.isArray(a[0]) ? (a[0] as string[]) : [String(a[0])]
      const o = (a[3] ?? {}) as { align?: string; lineHeightFactor?: number }
      return { lines, x: a[1], y: a[2], align: o.align ?? 'left', size: d.getFontSize(), lh: (o.lineHeightFactor ?? 1.15) * d.getFontSize(), widths: lines.map((l) => d.getTextWidth(l)) }
    })
    wrap('rect', (a) => ({ x: a[0], y: a[1], w: a[2], h: a[3], style: a[4] }))
    wrap('line', (a) => ({ a }))
    wrap('addImage', (a) => ({ x: a[2], y: a[3], w: a[4], h: a[5] }))
    wrap('setFillColor', (a) => ({ c: a }))
    wrap('setDrawColor', (a) => ({ c: a }))
    wrap('setTextColor', (a) => ({ c: a }))
    return d
  }
  return { jsPDF: Rec }
})

import * as zlib from 'zlib'
import { buildPayrollStatementPdfBuffer, buildSummaryRows, wrapToWidth, type StatementLook } from '@/lib/pdf/payroll-statement'
import { DEFAULT_PAY_SHEET } from '@/lib/payroll-pay-sheet'
import { resolveOrgBrand } from '@/lib/org-brand'
import type { PayrollStatementPayload } from '@/lib/payroll-statement'

const calls = () => (globalThis as unknown as { __calls: Call[] }).__calls
const BRAND = resolveOrgBrand({ name: 'Summit Roofing & Siding', phone: '555-010-0199', email: 'office@summit.example', address: '9 Pine Rd\nAsheville, NC 28801' })
const LOOK: StatementLook = { ...DEFAULT_PAY_SHEET, colors: { primary: '#1F4E79', accent: '#AE9346', text: '#111111', light: '#F2F2F2' }, logo: null }

const LONG_REASON = 'One-off: Carann Brown 26-0050, closer 7% + setter 6% of the $2,140 change order signed after the deposit was already paid, so the difference is made up here and not on the next job'
const base = (adjustments: PayrollStatementPayload['adjustments'], over: Partial<PayrollStatementPayload['totals']> = {}): PayrollStatementPayload => {
  const adj = adjustments.reduce((s, a) => s + a.amount, 0)
  return {
    period: { id: 'p1', label: '2026-W48 (Nov 23 - Nov 29)', cutoffAt: '2026-11-30T04:59:00Z', startAt: '2026-11-23T05:00:00Z', endAt: '2026-11-30T04:59:00Z', payDate: '2026-12-04', status: 'locked' },
    rep: { id: 'u1', name: 'Jordan Vale' },
    deals: [{ jobId: 'j1' } as never],
    hourly: null,
    periodUnits: null,
    totals: { grossCommission: 1400, hourlyEarnings: 0, periodUnitEarnings: 0, bonusEarnings: 250, adjustments: adj, chargebacksApplied: 0, netPayout: 1400 + 250 + adj, hasDeficit: false, ...over },
    chargebacks: [],
    bonuses: [],
    adjustments,
  }
}
const FIX = { id: 'a1', kind: 'fix', reason: LONG_REASON, amount: 154.5, jobId: 'j9', customer: 'Carann Brown', jobNumber: '26-0050' }
const URL_LONG = `https://crm.summit.example/commissions/statement/${'0123456789abcdef'.repeat(8)}`

type Rect = { x: number; y: number; w: number; h: number; page: number }
const render = (s: PayrollStatementPayload, o: { look?: StatementLook; statementUrl?: string } = {}) => {
  calls().length = 0
  const buf = buildPayrollStatementPdfBuffer(s, { brand: BRAND, look: o.look ?? LOOK, statementUrl: o.statementUrl })
  const all = [...calls()]
  const boxes = all.filter((c) => c.op === 'rect' && !(c.x === 0 && c.y === 0)).map((c) => ({ x: c.x as number, y: c.y as number, w: c.w as number, h: c.h as number, page: c.page })) as Rect[]
  const texts = all.filter((c) => c.op === 'text' && (c.y as number) > 86) // below the header band
  return { buf, all, boxes, texts, text: (b = buf) => b.toString('latin1') }
}
const overlaps = (a: Rect, b: Rect) => a.page === b.page && a.x < b.x + b.w - 0.01 && b.x < a.x + a.w - 0.01 && a.y < b.y + b.h - 0.01 && b.y < a.y + a.h - 0.01

describe('wrapToWidth', () => {
  it('keeps every line inside the width, even one long word with no spaces', () => {
    const { jsPDF } = jest.requireMock('jspdf')
    const doc = new jsPDF({ unit: 'pt', format: 'letter' })
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9)
    const lines = wrapToWidth(doc, `a ${'x'.repeat(300)} and then some more words after it`, 200)
    expect(lines.length).toBeGreaterThan(3)
    for (const l of lines) expect(doc.getTextWidth(l)).toBeLessThanOrEqual(200 + 0.01)
    expect(lines.join('').replace(/ /g, '')).toBe(`a${'x'.repeat(300)}andthensomemorewordsafterit`)
    expect(wrapToWidth(doc, '', 100)).toEqual([''])
  })
})

describe('pay statement summary PDF: layout', () => {
  it('is landscape letter with the same header band as the pay sheet and no footer', () => {
    const r = render(base([]))
    expect(r.text()).toMatch(/MediaBox \[0 0 792\.? 612\.?\]/)
    expect(r.texts.flatMap((t) => t.lines as string[]).join('|')).not.toMatch(/Generated|Confidential/)
    expect(r.all.find((c) => c.op === 'text' && (c.lines as string[])[0] === 'Pay statement summary')).toBeTruthy()
    expect(r.all.find((c) => c.op === 'text' && (c.lines as string[])[0] === 'Summit Roofing & Siding')).toBeTruthy()
  })

  it('long reason, long name and a long link: nothing runs past its column and no two blocks overlap', () => {
    const s = base([{ ...FIX, customer: 'Carann Brown-Wellington-Smythe the Third of Mecklenburg County' }, { id: 'a2', kind: 'fix', reason: 'x'.repeat(260), amount: -40 }])
    const r = render(s, { look: { ...LOOK, showMath: true }, statementUrl: URL_LONG })
    const detailRight = 36 + 190 + (720 - 190 - 130) - 8
    for (const t of r.texts) {
      const lines = t.lines as string[]
      lines.forEach((_l, i) => {
        const w = (t.widths as number[])[i]
        const left = t.align === 'right' ? (t.x as number) - w : (t.x as number)
        expect(left).toBeGreaterThanOrEqual(36 - 0.01)
        expect(left + w).toBeLessThanOrEqual(792 - 36 + 0.01)
      })
    }
    // the detail column text stays left of the Amount column
    const detail = r.texts.filter((t) => (t.x as number) === 36 + 190 + 8 && t.size === 9)
    expect(detail.length).toBeGreaterThan(0)
    for (const t of detail) for (const w of t.widths as number[]) expect(36 + 190 + 8 + w).toBeLessThanOrEqual(detailRight + 0.01)
    // wrapped: the long reason took several lines
    expect(detail.flatMap((t) => t.lines as string[]).length).toBeGreaterThan(4)
    // no two drawn boxes overlap
    for (let i = 0; i < r.boxes.length; i++) for (let j = i + 1; j < r.boxes.length; j++) expect(overlaps(r.boxes[i], r.boxes[j])).toBe(false)
    // top-down: each table row starts where the one above ended
    const rows = r.boxes.filter((b) => b.w === 720).sort((a, b) => a.y - b.y)
    for (let i = 1; i < rows.length; i++) if (rows[i].page === rows[i - 1].page) expect(rows[i].y).toBeGreaterThanOrEqual(rows[i - 1].y + rows[i - 1].h - 0.01)
    // every text baseline sits inside the box it belongs to, with room below its last line
    const callout = r.boxes.find((b) => b.w < 720 && b.x === 36)!
    const inCallout = r.texts.filter((t) => (t.x as number) === 36 + 12 && (t.y as number) >= callout.y && (t.y as number) < callout.y + callout.h + 400)
    const lastBaseline = Math.max(...inCallout.map((t) => (t.y as number) + ((t.lines as string[]).length - 1) * (t.lh as number)))
    expect(lastBaseline).toBeLessThanOrEqual(callout.y + callout.h - 2)
    // the link is on its own lines under the paragraph, wrapped inside the box
    const linkText = r.texts.filter((t) => t.size === 8 && (t.lines as string[]).join('').includes('0123456789abcdef'))
    expect(linkText.length).toBe(1)
    expect((linkText[0].lines as string[]).length).toBeGreaterThan(1)
    const para = r.texts.find((t) => (t.lines as string[]).join(' ').includes('Every line with its dates'))!
    expect(linkText[0].y as number).toBeGreaterThan((para.y as number) + ((para.lines as string[]).length - 1) * (para.lh as number))
  })

  it('a long list continues on new pages, header repeated, rows always top-down', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `a${i}`, kind: 'fix', reason: LONG_REASON, amount: 10, jobId: `j${i}`, customer: `Customer ${i}`, jobNumber: `26-${i}` }))
    const r = render(base(many), { look: { ...LOOK, showMath: true }, statementUrl: URL_LONG })
    const pages = Math.max(...r.all.map((c) => c.page))
    expect(pages).toBeGreaterThan(1)
    expect(r.all.filter((c) => c.op === 'text' && (c.lines as string[])[0] === 'Category').length).toBe(pages)
    for (let i = 0; i < r.boxes.length; i++) for (let j = i + 1; j < r.boxes.length; j++) expect(overlaps(r.boxes[i], r.boxes[j])).toBe(false)
    for (const b of r.boxes) expect(b.y + b.h).toBeLessThanOrEqual(612 - 36 + 0.01)
    for (let p = 1; p <= pages; p++) {
      const ys = r.boxes.filter((b) => b.page === p && b.w === 720).map((b) => b.y)
      expect(ys).toEqual([...ys].sort((a, b) => a - b))
    }
  })

  it('a deficit alert wraps inside its own box and the table starts below it', () => {
    const r = render(base([], { hasDeficit: true, netPayout: -85, chargebacksApplied: 1735 }))
    const alert = r.boxes.find((b) => b.w === 720 && b.y > 100 && b.h < 80 && b.h > 40)!
    expect(alert).toBeTruthy()
    const table = r.all.find((c) => c.op === 'text' && (c.lines as string[])[0] === 'Category')!
    expect((table.y as number) - 16).toBeGreaterThanOrEqual(alert.y + alert.h)
  })

  it('totals are unchanged: the rows add up to the net payout printed in the block', () => {
    const s = base([FIX, { id: 'a2', kind: 'fix', reason: 'gutter credit', amount: -40 }, { id: 'm', kind: 'weekly_minimum', reason: 'Weekly minimum - greater of $1,500 or $1,400', amount: 100 }], { chargebacksApplied: 25 })
    s.totals.netPayout = 1400 + 250 + 154.5 - 40 + 100 - 25
    const rows = buildSummaryRows(s, DEFAULT_PAY_SHEET)
    const money = (t: string) => Number(t.replace(/[$,]/g, ''))
    expect(Math.round(rows.reduce((a, r) => a + money(r.amount), 0) * 100) / 100).toBe(s.totals.netPayout)
    const r = render(s)
    expect(r.all.some((c) => c.op === 'text' && (c.lines as string[])[0] === '$1,839.50')).toBe(true)
  })
})

describe('pay statement summary PDF: words', () => {
  it('a fix tied to a job is Commission with the customer; a plain one is an Adjustment / Correction; the minimum keeps its name', () => {
    const rows = buildSummaryRows(
      base([FIX, { id: 'a2', kind: 'fix', reason: 'gutter credit', amount: -40 }, { id: 'a3', kind: 'fix', reason: 'spiff', amount: 25 }, { id: 'm', kind: 'weekly_minimum', reason: 'math', amount: 100 }, { id: 'ar', kind: 'advance_recovery', reason: 'Repaying advance $500', amount: -500 }]),
      DEFAULT_PAY_SHEET
    )
    const fixes = rows.slice(3, -1)
    expect(fixes.map((r) => [r.label, r.detail])).toEqual([
      ['Commission', `26-0050 · Carann Brown — ${LONG_REASON}`],
      ['Correction', 'gutter credit'],
      ['Adjustment', 'spiff'],
      ['Weekly Minimum', undefined], // its math stays show-math-only
      ['Advance Repaid', 'Repaying advance $500'],
    ])
  })

  it('a fix / withholding reason always prints (adjustmentReasonVisible); show math only adds the weekly-minimum math', () => {
    const s = base([FIX, { id: 'a2', kind: 'fix', reason: 'Gutter credit, 6% back', amount: -40 }])
    const off = render(s).texts.flatMap((t) => t.lines as string[]).join('\n')
    expect(off).toContain('26-0050 · Carann Brown')
    expect(off).toContain('One-off: Carann')
    expect(off).toContain('Gutter credit, 6% back')
    const min = buildSummaryRows(base([{ id: 'm', kind: 'weekly_minimum', reason: 'greater of $1,500 or $1,400', amount: 100 }]), { labels: {}, showMath: false })[3]
    expect(min.detail).toBeUndefined()
    expect(buildSummaryRows(base([{ id: 'm', kind: 'weekly_minimum', reason: 'greater of $1,500 or $1,400', amount: 100 }]), { labels: {}, showMath: true })[3].detail).toBe('greater of $1,500 or $1,400')
  })

  it("a company's own label for a pay type wins", () => {
    const rows = buildSummaryRows(base([{ id: 'a2', kind: 'fix', reason: 'x', amount: -40 }]), { labels: { fix: 'Payroll Fix' }, showMath: false })
    expect(rows[3].label).toBe('Payroll Fix')
  })
})

describe('pay statement summary PDF: company look', () => {
  it("uses the company's colors, never the old blue", () => {
    const r = render(base([]), { look: { ...LOOK, showMath: false } })
    const colors = r.all.filter((c) => c.op === 'setFillColor' || c.op === 'setDrawColor').map((c) => (c.c as number[]).join(','))
    expect(colors).toContain('31,78,121') // primary #1F4E79
    expect(colors).toContain('174,147,70') // accent #AE9346
    const everything = r.all.filter((c) => c.op.startsWith('set') && Array.isArray(c.c)).map((c) => (c.c as number[]).join(','))
    expect(everything).not.toContain('79,70,229')
    expect(everything).not.toContain('30,58,95')
  })

  it('the logo is fitted by logo-fit at its own ratio inside the band, on a white chip', () => {
    const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
    const crc = (b: Buffer) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = crcT[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
    const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]) }
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(400, 0); ihdr.writeUInt32BE(100, 4); ihdr[8] = 8; ihdr[9] = 2
    const raw = Buffer.concat(Array.from({ length: 100 }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(400 * 3)])))
    const png = new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]))
    const r = render(base([]), { look: { ...LOOK, logo: { data: png, format: 'PNG' } } })
    const img = r.all.filter((c) => c.op === 'addImage')
    expect(img).toHaveLength(1)
    expect((img[0].w as number) / (img[0].h as number)).toBeCloseTo(4, 5)
    expect(img[0].w as number).toBeLessThanOrEqual(130 + 1e-9)
    expect(img[0].h as number).toBeLessThanOrEqual(46 + 1e-9)
  })

  it('another company gets no original-company logo when none is given', () => {
    const r = render(base([]), { look: { ...LOOK } })
    expect(r.all.some((c) => c.op === 'addImage')).toBe(false)
  })
})

describe('small fixes', () => {
  it('a zero Chargebacks row prints $0.00, not -$0.00; a real one keeps its minus', () => {
    const { formatNegativePayrollMoney } = jest.requireActual('@/lib/pdf/payroll-statement')
    expect(formatNegativePayrollMoney(0)).toBe('$0.00')
    expect(formatNegativePayrollMoney(-0)).toBe('$0.00')
    expect(formatNegativePayrollMoney(25)).toBe('-$25.00')
    const rows = buildSummaryRows(base([]), DEFAULT_PAY_SHEET)
    expect(rows[rows.length - 1]).toMatchObject({ label: 'Commission adjustments', amount: '$0.00', red: false })
  })

  it('the screen and email label for the adjustments total uses the same words as the PDF rows', () => {
    const { adjustmentsLabel } = jest.requireActual('@/lib/payroll-format')
    expect(adjustmentsLabel(undefined)).toBe('Fixes')
    expect(adjustmentsLabel([{ kind: 'fix', jobId: 'j', amount: 5 }])).toBe('Commission')
    expect(adjustmentsLabel([{ kind: 'fix', jobId: 'j', amount: 5 }, { kind: 'fix', amount: -5 }, { kind: 'weekly_minimum', amount: 9 }, { kind: 'advance_recovery', amount: -9 }])).toBe('Commission & Correction & Weekly Minimum & Advance Repaid')
    expect(adjustmentsLabel([{ kind: 'fix', amount: -5 }], { fix: 'Payroll Fix' })).toBe('Payroll Fix')
  })
})

describe('logo download', () => {
  it('has a ~5 s timeout and falls back to no logo when the download fails or hangs', async () => {
    const { loadLogo, LOGO_TIMEOUT_MS } = jest.requireActual('@/lib/payroll-pay-look')
    expect(LOGO_TIMEOUT_MS).toBe(5000)
    const admin = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { logo_url: null, settings: {} } }) }) }) }) }
    jest.doMock('@/lib/org-logo-serve', () => ({ signedOrgLogoUrl: async () => 'https://files.example/logo.png' }))
    jest.resetModules()
    const mod = jest.requireActual('@/lib/payroll-pay-look')
    const seen: Array<AbortSignal | undefined> = []
    const orig = global.fetch
    global.fetch = jest.fn((_u: unknown, init?: RequestInit) => { seen.push(init?.signal ?? undefined); return Promise.reject(new DOMException('aborted', 'TimeoutError')) }) as never
    try {
      expect(await mod.loadLogo(admin as never, 'o1')).toBeNull()
      expect(seen[0]).toBeInstanceOf(AbortSignal)
    } finally {
      global.fetch = orig
      jest.dontMock('@/lib/org-logo-serve')
    }
    void loadLogo
  })
})

describe('pay statement summary PDF: Detail column says where the pay comes from (2026-12-17)', () => {
  const { fullWeek, emptyWeek, manyWeek } = jest.requireActual('@/lib/test-helpers/pay-statement-detail') as typeof import('@/lib/test-helpers/pay-statement-detail')
  const DETAIL_X = 36 + 190 + 8
  /** The PDF's table, read back from what was drawn: [category, detail lines, amount] per drawn row part, in page order. */
  const table = (s: PayrollStatementPayload, look: StatementLook = LOOK) => {
    const r = render(s, { look })
    const out: Array<{ page: number; label: string; detail: string[]; amount: string }> = []
    const rows = r.boxes.filter((b) => b.w === 720 && b.h >= 26 && !(b.h === 24))
    for (const b of rows) {
      const inRow = r.all.filter((t) => t.op === 'text' && t.page === b.page && (t.y as number) === b.y + 17)
      const label = inRow.find((t) => (t.x as number) === 36 + 8)
      if (!label) continue
      out.push({
        page: b.page,
        label: (label.lines as string[]).join(' '),
        detail: inRow.filter((t) => (t.x as number) === DETAIL_X).flatMap((t) => t.lines as string[]),
        amount: inRow.filter((t) => t.align === 'right').map((t) => (t.lines as string[]).join('')).join(''),
      })
    }
    return { r, out }
  }
  const money = (t: string) => Number(t.replace(/[$,]/g, ''))

  it('golden: 3 commission jobs, hourly, sit pay, a bonus, a fix and a chargeback', () => {
    const { out, r } = table(fullWeek())
    expect(out.map((o) => [o.label, o.detail, o.amount])).toEqual([
      ['Commission advance', ['26-0052 · Jordan Miller · 418 Oak Hollow Dr · $1,200.00', '26-0055 · Priya Natarajan · 77 Brook Ln · $837.00', '26-0058 · Sam Ortiz · 12 Ridge Ct · $300.00'], '$2,337.00'],
      ['Hourly', ['10 regular hrs × $20.00/hr = $200.00', '2 overtime hrs × $30.00/hr = $60.00'], '$260.00'],
      ['Sit / sale pay', ['2 sit pay × $25.00 = $50.00'], '$50.00'],
      ['Bonuses', ['Storm week spiff · $150.00'], '$150.00'],
      ['Correction', ['Gutter credit'], '-$40.00'],
      ['Commission adjustments', ['Advance recovered: 26-0031 · Dana Reyes · 5 Elm St · -$75.00'], '-$75.00'], // reason hidden without show math
    ])
    // the activity count is the number of jobs listed (the setter line on 26-0058 is the same job)
    expect(r.texts.flatMap((t) => t.lines as string[]).join(' ')).toContain('Period activity: 3 commission deals · 2 sits · 12 hourly hrs · 1 commission adjustment')
    // detail text is the company's dark ink, never gray
    const inks = r.all.filter((c) => c.op === 'setTextColor').map((c) => (c.c as number[]).join(','))
    expect(inks.every((c) => c === '17,17,17' || c === '255,255,255' || c === '185,28,28')).toBe(true)
  })

  it('amounts are unchanged from before the Detail fix, and every listed item adds up to its row', () => {
    // Recorded from the code before this change (same fixtures).
    const before: Record<string, Array<[string, string]>> = {
      full: [['Commission', '$2,337.00'], ['Hourly', '$260.00'], ['Sit / sale pay', '$50.00'], ['Bonuses', '$150.00'], ['Correction', '-$40.00'], ['Chargebacks', '-$75.00']],
      empty: [['Commission', '$0.00'], ['Hourly', '$0.00'], ['Chargebacks', '$0.00']],
      many: [['Commission', '$7,770.00'], ['Hourly', '$0.00'], ['Chargebacks', '$0.00']],
    }
    // Only the words changed since (Nathan 2026-12-17, legal); the amounts are compared as recorded.
    const renamed: Record<string, string> = { Commission: 'Commission advance', Chargebacks: 'Commission adjustments' }
    for (const k of Object.keys(before)) before[k] = before[k].map(([l, a]) => [renamed[l] ?? l, a])
    const weeks = { full: fullWeek(), empty: emptyWeek(), many: manyWeek() }
    for (const [k, s] of Object.entries(weeks)) {
      const rows = buildSummaryRows(s, DEFAULT_PAY_SHEET)
      expect(rows.map((x) => [x.label, x.amount])).toEqual(before[k])
      expect(Math.round(rows.reduce((a, x) => a + money(x.amount), 0) * 100) / 100).toBe(s.totals.netPayout)
      for (const label of ['Commission advance', 'Bonuses', 'Commission adjustments']) {
        const row = rows.find((x) => x.label === label)
        if (!row || !row.detail || !/\$/.test(row.detail)) continue
        const sum = row.detail.split('\n').reduce((a, l) => a + money(l.slice(l.lastIndexOf('· ') + 2)), 0)
        expect(Math.round(sum * 100) / 100).toBe(money(row.amount))
      }
    }
  })

  it('golden: a week with nothing says so instead of leaving Detail blank', () => {
    const { out, r } = table(emptyWeek())
    expect(out.map((o) => [o.label, o.detail, o.amount])).toEqual([
      ['Commission advance', ['No commission this week'], '$0.00'],
      ['Hourly', ['No hours this week'], '$0.00'],
      ['Commission adjustments', ['None'], '$0.00'],
    ])
    expect(r.texts.flatMap((t) => t.lines as string[]).join(' ')).not.toContain('Period activity')
  })

  it('hourly detail always adds up to the stored hourly pay on the row', () => {
    const s = fullWeek()
    const hourlyDetail = (st: PayrollStatementPayload) => buildSummaryRows(st, DEFAULT_PAY_SHEET).find((r) => r.label === 'Hourly')!
    // split matches the stored total: hours × rate lines, adding up to the row
    const ok = hourlyDetail(s)
    const sum = ok.detail!.split('\n').reduce((a, l) => a + money(l.slice(l.lastIndexOf('= ') + 2)), 0)
    expect(sum).toBe(money(ok.amount))
    // stored pay differs from the computed split (e.g. clock hours re-synced): one line with the row's own amount, no rate math
    s.hourly = { ...s.hourly!, total: 275 }
    s.totals.hourlyEarnings = 275
    expect(hourlyDetail(s)).toMatchObject({ amount: '$275.00', detail: '10 regular hrs + 2 overtime hrs · $275.00' })
    // stored pay with no hours split at all
    s.hourly = { ...s.hourly!, regularHours: 0, overtimeHours: 0, regularEarnings: 0, overtimeEarnings: 0, total: 90 }
    s.totals.hourlyEarnings = 90
    expect(hourlyDetail(s).detail).toBe('Hourly pay · $90.00')
    // one hour reads "hr"
    s.hourly = { regularHours: 1, overtimeHours: 0, hourlyRate: 20, regularEarnings: 20, overtimeEarnings: 0, total: 20, notes: null }
    s.totals.hourlyEarnings = 20
    expect(hourlyDetail(s).detail).toBe('1 regular hr × $20.00/hr = $20.00')
  })

  it('the screen uses the company words sent with the statement', () => {
    const { renderToStaticMarkup } = jest.requireActual('react-dom/server')
    const { createElement } = jest.requireActual('react')
    const View = jest.requireActual('@/components/payroll/PayrollStatementView').default
    const html: string = renderToStaticMarkup(createElement(View, { statement: { ...fullWeek(), payLabels: { statement_commission: 'Advance on commission', commission_adjustments: 'Recoveries', advance_recovered: 'Recovered' } } }))
    expect(html).toContain('Advance on commission')
    expect(html).toContain('Recoveries')
    expect(html).toContain('Recovered: 26-0031')
    expect(html).not.toContain('Commission advance')
  })

  it("a company's own words win (pay sheet labels)", () => {
    const rows = buildSummaryRows(fullWeek(), { labels: { statement_commission: 'Advance on commission', commission_adjustments: 'Recoveries', advance_recovered: 'Recovered' }, showMath: false })
    expect(rows[0].label).toBe('Advance on commission')
    expect(rows[rows.length - 1]).toMatchObject({ label: 'Recoveries', detail: 'Recovered: 26-0031 · Dana Reyes · 5 Elm St · -$75.00' })
  })

  it('with show math on, money taken back also gives its reason', () => {
    const rows = buildSummaryRows(fullWeek(), { labels: {}, showMath: true })
    expect(rows[rows.length - 1].detail).toBe('Advance recovered: 26-0031 · Dana Reyes · 5 Elm St, Customer cancelled after install date moved · -$75.00')
  })

  it('golden: 60 jobs all listed, the row continues on the next page under a repeated header, amount printed once', () => {
    const { out, r } = table(manyWeek())
    const pages = Math.max(...r.all.map((c) => c.page))
    expect(pages).toBeGreaterThan(1)
    const commission = out.filter((o) => o.label.startsWith('Commission advance'))
    expect(commission.length).toBeGreaterThan(1)
    expect(commission[0].label).toBe('Commission advance')
    expect(commission.slice(1).every((o) => o.label === 'Commission advance (continued)' && o.amount === '')).toBe(true)
    expect(commission[0].amount).toBe('$7,770.00')
    const listed = commission.flatMap((o) => o.detail)
    expect(listed).toHaveLength(60)
    expect(listed[0]).toBe('26-0100 · Customer Number 1 · 100 Long Meadow Parkway · $100.00')
    expect(listed[59]).toBe('26-0159 · Customer Number 60 · 159 Long Meadow Parkway · $159.00')
    expect(listed.join(' ')).not.toMatch(/more/)
    // a header on every page that holds part of the table; nothing below the bottom margin; no boxes overlap
    for (const p of Array.from(new Set(commission.map((o) => o.page)))) expect(r.all.some((c) => c.op === 'text' && c.page === p && (c.lines as string[])[0] === 'Category')).toBe(true)
    for (const b of r.boxes) expect(b.y + b.h).toBeLessThanOrEqual(612 - 36 + 0.01)
    for (let i = 0; i < r.boxes.length; i++) for (let j = i + 1; j < r.boxes.length; j++) expect(overlaps(r.boxes[i], r.boxes[j])).toBe(false)
    expect(r.texts.flatMap((t) => t.lines as string[]).join(' ')).toContain('Period activity: 60 commission deals')
    expect(r.text()).toMatch(/MediaBox \[0 0 792\.? 612\.?\]/) // still landscape
  })

  it('the email lists the same rows and details as the PDF (one source)', () => {
    const { buildPayrollStatementEmailHtml } = jest.requireActual('@/lib/payroll-statement-email')
    const html: string = buildPayrollStatementEmailHtml({ recipientName: 'Taylor', statement: fullWeek(), statementUrl: 'https://crm.summit.example/x', pdfAttached: true })
    for (const row of buildSummaryRows(fullWeek(), DEFAULT_PAY_SHEET)) {
      expect(html).toContain(row.amount)
      for (const line of (row.detail ?? '').split('\n').filter(Boolean)) expect(html).toContain(line.replace(/&/g, '&amp;'))
    }
    expect(html).not.toContain('Customer cancelled') // reason only with show math
    expect(html).not.toMatch(/#6B7280;[^"]*width: 180px/)
  })
})
