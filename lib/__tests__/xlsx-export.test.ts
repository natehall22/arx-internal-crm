import { strFromU8, unzipSync } from 'fflate'

import { parseCsv } from '@/lib/csv'
import { sheetToCsv, sheetToXlsx, type ExportSheet } from '@/lib/xlsx-export'
import { readXlsx } from '@/lib/test-helpers/xlsx-read'

const sheet: ExportSheet = {
  file: 'profit', title: 'Profit by job', company: 'Oak & Sons <Test>', dates: 'All time', filters: ['Status is not Cancelled'],
  columns: [{ label: 'Customer' }, { label: 'Profit', type: 'money' }, { label: 'Margin %', type: 'percent' }, { label: 'Sold on', type: 'date' }, { label: 'Jobs', type: 'number' }],
  rows: [['=HYPERLINK("x")', -1250.5, -12.5, '2026-12-28', 3], ['+1 704 555 0101', 4000, 23.4, '2026-03-01 18:30', 1], ['@SUM(A1)', null, null, null, 0], ['-2+3', 0, 0, 'no date', 2]],
  totals: ['Total', 2749.5, null, null, 6],
  notes: ['1 job without costs.'],
}

describe('the one spreadsheet writer', () => {
  const x = readXlsx(sheetToXlsx(sheet))
  const at = x.rows.findIndex((r) => r?.[0]?.v === 'Customer')

  it('puts title, company, dates and filters on top, then a bold header row that stays when scrolling', () => {
    expect(x.rows.slice(0, 4).map((r) => r[0].v)).toEqual(['Profit by job', 'Oak & Sons <Test>', 'Dates: All time', 'Filters: Status is not Cancelled'])
    expect(x.rows[at].map((c) => [c.v, c.s])).toEqual(sheet.columns.map((c) => [c.label, 1]))
    expect(x.xml).toContain(`<pane ySplit="${at + 1}" topLeftCell="A${at + 2}" activePane="bottomLeft" state="frozen"/>`)
    expect(x.xml.match(/<col /g)).toHaveLength(sheet.columns.length)
  })

  it('every cell matches the CSV: money, percents and dates as real numbers, losses negative', () => {
    const csv = parseCsv(sheetToCsv(sheet))
    sheet.rows.forEach((_, i) => {
      sheet.columns.forEach((col, j) => {
        const cell = x.rows[at + 1 + i][j]
        const raw = csv[1 + i][j]
        if (raw === '') return expect(cell?.v ?? null).toBeNull()
        if (col.type === 'money' || col.type === 'number') return expect([cell.text, cell.v]).toEqual([false, Number(raw)])
        if (col.type === 'percent') return expect(Number(cell.v) * 100).toBeCloseTo(Number(raw), 10)
        if (col.type === 'date' && /^\d{4}/.test(raw)) return expect(new Date(Date.UTC(1899, 11, 30) + Number(cell.v) * 86_400_000).toISOString().slice(0, 10)).toBe(raw.slice(0, 10))
        // Text: the same words; the CSV adds an apostrophe where the cell could run, the workbook keeps a plain string.
        expect([cell.text, cell.v]).toEqual([true, raw.replace(/^'/, '')])
      })
    })
    expect(x.rows[at + 1][1].s).toBe(3)
    const totals = x.rows[at + 1 + sheet.rows.length]
    expect([totals[0].v, totals[1].v, totals[4].v]).toEqual(['Total', 2749.5, 6])
    expect(x.rows[x.rows.length - 1][0].v).toBe('1 job without costs.')
  })

  it('text never becomes a formula', () => {
    expect(x.xml).not.toContain('<f')
    for (const words of ['=HYPERLINK("x")', '@SUM(A1)', '-2+3']) expect(x.rows.flat().find((c) => c?.v === words)?.text).toBe(true)
    const csv = sheetToCsv(sheet)
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`)
    expect(csv).toContain(`'@SUM(A1)`)
    expect(csv).toContain(`'-2+3`)
  })
})

it('prints one page wide, and never names the tab "History", which Excel refuses', () => {
  const x = readXlsx(sheetToXlsx({ ...sheet, title: 'History' }))
  expect(x.xml).toContain('<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>')
  expect(x.xml).toContain('fitToWidth="1" fitToHeight="0"')
  expect(strFromU8(unzipSync(sheetToXlsx({ ...sheet, title: 'History' }))['xl/workbook.xml'])).toContain('name="History report"')
})

