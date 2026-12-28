/**
 * The ONE spreadsheet writer: a real .xlsx (and the matching CSV) from one description of a sheet. Used by every report and by
 * the Job Profit Tracker, in the browser and on the server. Built with fflate (already a dependency): a workbook is a zip of XML.
 *
 * Money, percents, numbers and dates are real cells; text is always a plain string cell (never a formula, whatever it starts
 * with). Money and percents below zero show in red with their minus sign. The header row stays put when scrolling.
 */
import { strToU8, zipSync } from 'fflate'

import { excelCsvCell } from '@/lib/csv'

export type ExportType = 'text' | 'number' | 'money' | 'percent' | 'date' | 'bool'
export type ExportColumn = { label: string; /** Default text. percent = 23.4 means 23.4%. */ type?: ExportType | string; /** In characters; default fits the contents. */ width?: number }
export type ExportValue = string | number | boolean | null | undefined
export type ExportSheet = {
  /** File name without its ending. */
  file: string
  title: string
  company?: string | null
  /** The date range in words, e.g. "Last 30 days". */
  dates?: string | null
  /** Filters that are on, in words. */
  filters?: string[]
  columns: ExportColumn[]
  /** One array per row, in the columns' order. Dates are 'YYYY-MM-DD', or 'YYYY-MM-DD HH:MM' already in company time; anything else in a date column stays text. */
  rows: ExportValue[][]
  /** The totals row, where the screen has totals. */
  totals?: ExportValue[] | null
  /** Lines under the table ("Cut short: …"). */
  notes?: (string | null | undefined)[]
}

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

/** A file name every system takes. */
export const exportFileName = (name: string) => name.replace(/[/\\:*?"<>|\u0000-\u001f]+/g, ' ').trim().slice(0, 120) || 'report'

/** The same rows as CSV: column names, rows, then the notes. */
export function sheetToCsv(s: ExportSheet): string {
  // A number is never read as a formula; only text is guarded.
  const cell = (v: ExportValue) => (typeof v === 'number' ? String(v) : excelCsvCell(typeof v === 'boolean' ? String(v) : v))
  const lines = [s.columns.map((c) => cell(c.label)).join(','), ...s.rows.map((r) => r.map(cell).join(','))]
  for (const n of s.notes ?? []) if (n) lines.push(cell(n))
  return lines.join('\n')
}

// Cell styles: the order of <cellXfs> below.
const PLAIN = 0, HEAD = 1, TITLE = 2, MONEY = 3, PERCENT = 4, DATE = 5, TOTAL = 6, TOTAL_MONEY = 7, TOTAL_PERCENT = 8, DATE_TIME = 9

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

const esc = (s: string) => s.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\uD800-\uDFFF]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function ref(col: number, row: number): string {
  let letters = ''
  for (let n = col + 1; n > 0; n = Math.floor((n - 1) / 26)) letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters
  return `${letters}${row}`
}

/**
 * Days (and the time, as their fraction) since Excel's day 0. null = not a plain day or company day and time, so it is written
 * as the text it is: a raw timestamp is never cut to a day here (that would be the wrong day for an evening).
 */
function dateSerial(v: string): { n: number; timed: boolean } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?$/.exec(v)
  if (!m) return null
  const n = (Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0)) - Date.UTC(1899, 11, 30)) / 86_400_000
  return { n: Number(n.toFixed(10)), timed: !!m[4] }
}

function cellXml(at: string, v: ExportValue, type: string, total: boolean): string {
  const style = (s: number) => (s ? ` s="${s}"` : '')
  const plain = total ? TOTAL : PLAIN
  if (v === null || v === undefined || v === '') return total ? `<c r="${at}"${style(plain)}/>` : ''
  if (typeof v === 'number' && Number.isFinite(v)) {
    if (type === 'money') return `<c r="${at}"${style(total ? TOTAL_MONEY : MONEY)}><v>${v}</v></c>`
    if (type === 'percent') return `<c r="${at}"${style(total ? TOTAL_PERCENT : PERCENT)}><v>${Number((v / 100).toPrecision(15))}</v></c>`
    return `<c r="${at}"${style(plain)}><v>${v}</v></c>`
  }
  if (type === 'date' && typeof v === 'string') {
    const serial = dateSerial(v)
    if (serial) return `<c r="${at}"${style(serial.timed ? DATE_TIME : DATE)}><v>${serial.n}</v></c>`
  }
  return text(at, String(v), plain)
}
/** A plain string cell: Excel never evaluates it. */
const text = (at: string, v: string, s = PLAIN) => `<c r="${at}" t="inlineStr"${s ? ` s="${s}"` : ''}><is><t xml:space="preserve">${esc(v.slice(0, 32000))}</t></is></c>`

const WIDTH_MIN: Record<string, number> = { money: 14, date: 13, percent: 10, number: 10 }

function sheetXml(s: ExportSheet): string {
  const rows: string[] = []
  let n = 0
  const add = (cells: string) => { n++; if (cells) rows.push(`<row r="${n}">${cells}</row>`) }
  add(text('A1', s.title, TITLE))
  if (s.company) add(text(`A${n + 1}`, s.company))
  if (s.dates) add(text(`A${n + 1}`, `Dates: ${s.dates}`))
  if (s.filters?.length) add(text(`A${n + 1}`, `Filters: ${s.filters.join('; ')}`))
  add('')
  add(s.columns.map((c, i) => text(ref(i, n + 1), c.label, HEAD)).join(''))
  const head = n
  const line = (values: ExportValue[], total: boolean) => add(s.columns.map((c, i) => cellXml(ref(i, n + 1), values[i], c.type ?? 'text', total)).join(''))
  for (const r of s.rows) line(r, false)
  if (s.totals) line(s.totals, true)
  const notes = (s.notes ?? []).filter((x): x is string => !!x)
  if (notes.length) add('')
  for (const note of notes) add(text(`A${n + 1}`, note))

  const widths = s.columns.map((c, i) => {
    if (c.width) return c.width
    let longest = c.label.length + 2
    for (const r of s.rows) longest = Math.max(longest, String(r[i] ?? '').length + 2)
    return Math.min(45, Math.max(WIDTH_MIN[c.type ?? 'text'] ?? 9, longest))
  })
  return `${XML}<worksheet xmlns="${MAIN}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0"><pane ySplit="${head}" topLeftCell="A${head + 1}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A${head + 1}" sqref="A${head + 1}"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>${widths.length ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : ''}<sheetData>${rows.join('')}</sheetData><pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/><pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>`
}

const STYLES = `${XML}<styleSheet xmlns="${MAIN}"><numFmts count="4"><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00;[Red]\\-&quot;$&quot;#,##0.00"/><numFmt numFmtId="165" formatCode="0.0%;[Red]\\-0.0%"/><numFmt numFmtId="166" formatCode="mmm d, yyyy"/><numFmt numFmtId="167" formatCode="mmm d, yyyy h:mm AM/PM"/></numFmts><fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="3"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="medium"/><diagonal/></border><border><left/><right/><top style="medium"/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="10"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1"/><xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="2" xfId="0" applyFont="1" applyBorder="1"/><xf numFmtId="164" fontId="1" fillId="0" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/><xf numFmtId="165" fontId="1" fillId="0" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/><xf numFmtId="167" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`

/** The workbook's bytes. */
export function sheetToXlsx(s: ExportSheet): Uint8Array {
  const name = s.title.replace(/[[\]:*?/\\]+/g, ' ').trim().slice(0, 31).replace(/^'+|'+$/g, '') || 'Report'
  // Excel keeps "History" for itself and calls a workbook with it damaged.
  const tab = /^history$/i.test(name) ? `${name} report` : name
  const files: Record<string, string> = {
    '[Content_Types].xml': `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    '_rels/.rels': `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${XML}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets><sheet name="${esc(tab)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': STYLES,
    'xl/worksheets/sheet1.xml': sheetXml(s),
  }
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, xml]) => [name, strToU8(xml)])))
}
