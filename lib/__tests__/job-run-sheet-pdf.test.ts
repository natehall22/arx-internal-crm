/** @jest-environment node */
import { RUN_SHEET_FOOT } from '@/lib/industry-profiles'
import { RUN_SHEET_FIELD_KEYS, RUN_SHEET_FIELD_LABELS, type JobRunSheetData, type RunSheetField, type RunSheetFieldKey } from '@/lib/job-run-sheet'
import { generateJobRunSheetPDF } from '@/lib/pdf/job-run-sheet'

function pages(pdf: Buffer): number {
  return (pdf.toString('latin1').match(/\/Type \/Page(?!s)/g) ?? []).length
}
function text(pdf: Buffer): string {
  return pdf.toString('latin1')
}
function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1
}

function field(key: RunSheetFieldKey, value: string | null): RunSheetField {
  return { key, label: RUN_SHEET_FIELD_LABELS[key], source: '', computed: value, override: null, value, edited: false }
}

function sheet(over: Partial<JobRunSheetData> = {}, values: Partial<Record<RunSheetFieldKey, string>> = {}): JobRunSheetData {
  const fields = {} as Record<RunSheetFieldKey, RunSheetField>
  for (const k of RUN_SHEET_FIELD_KEYS) fields[k] = field(k, values[k] ?? null)
  return {
    jobId: 'j1',
    orgName: 'ARX Roofing & Exteriors',
    orgPhone: null,
    jobNumber: '26-0042',
    jobType: 'roof_replacement',
    status: 'scheduled',
    address: '12 Elm St',
    scheduledDate: '2026-12-10',
    scheduledTimeStart: '07:30:00',
    estimatedDurationHours: 8,
    permitRequired: false,
    permitNumber: null,
    proposalNumber: 'P-00001',
    homeowner: { label: 'Homeowner', name: 'Pat Example', phone: '7045550100' },
    runningJob: { label: 'Running the job', name: 'Crew A', phone: null },
    soldBy: null,
    measurements: [{ label: 'Roof squares', value: '32.5' }],
    fields,
    headsUp: [],
    soldScope: null,
    coverage: {} as JobRunSheetData['coverage'],
    materialOrder: [],
    roofWork: true,
    changeOrders: [],
    signedContracts: [],
    anyEdits: false,
    overridesUpdatedAt: null,
    generatedAt: '2026-12-09T12:00:00.000Z',
    ...over,
  }
}

const lines = (tag: string, n: number) => Array.from({ length: n }, (_, i) => `${tag} line ${i + 1}`).join('\n')

describe('job run sheet PDF page flow', () => {
  it('a short job stays one page with no page numbers and no cut notices', () => {
    const pdf = generateJobRunSheetPDF(
      sheet({ headsUp: [{ label: null, body: 'Gate code 1234' }] }, { scope_of_work: 'Tear off and replace.' })
    )
    const t = text(pdf)
    expect(pages(pdf)).toBe(1)
    expect(t).toContain('Gate code 1234')
    expect(t).toContain('READ BEFORE YOU START')
    expect(t).toContain('PHOTO CHECKLIST')
    expect(t).not.toContain('Page 1 of')
    expect(t).not.toContain('NO ROOM TO PRINT')
    expect(t).not.toContain('More notes in the CRM')
  })

  it('long crew notes (40 lines over 3 notes) flow onto more pages and every line prints', () => {
    const pdf = generateJobRunSheetPDF(
      sheet({
        headsUp: [
          { label: 'Structural', body: lines('Alpha', 16) },
          { label: 'Rafters', body: lines('Bravo', 14) },
          { label: null, body: lines('Charlie', 10) },
        ],
      })
    )
    const t = text(pdf)
    expect(pages(pdf)).toBeGreaterThanOrEqual(2)
    for (const [tag, n] of [['Alpha', 16], ['Bravo', 14], ['Charlie', 10]] as const) {
      for (let i = 1; i <= n; i += 1) expect(t).toContain(`(${tag} line ${i})`)
    }
    expect(t).not.toContain('NO ROOM TO PRINT')
    expect(t).not.toContain('More notes in the CRM')
  })

  it('continuation pages carry the header and every page is numbered', () => {
    const pdf = generateJobRunSheetPDF(sheet({ headsUp: [{ label: null, body: lines('Note', 60) }] }))
    const t = text(pdf)
    const total = pages(pdf)
    expect(total).toBeGreaterThanOrEqual(2)
    for (let n = 1; n <= total; n += 1) expect(t).toContain(`(Page ${n} of ${total})`)
    for (let n = 2; n <= total; n += 1) expect(t).toMatch(new RegExp(`Job 26-0042 .{1,4} 12 Elm St .{1,4} continued .{1,4} page ${n} of ${total}\\)`))
  })

  it('photo checklist, sign-off and field-notes lines appear once, on the last page', () => {
    const pdf = generateJobRunSheetPDF(
      sheet({ headsUp: [{ label: null, body: lines('Note', 60) }] }, { scope_of_work: lines('Scope', 30) })
    )
    const t = text(pdf)
    expect(count(t, 'PHOTO CHECKLIST')).toBe(1)
    expect(count(t, '(Crew lead)')).toBe(1)
    // The checklist is drawn after the last page's content, so it comes after the final scope line.
    expect(t.indexOf('PHOTO CHECKLIST')).toBeGreaterThan(t.indexOf('(Scope line 30)'))
  })

  it('long scope and add-ons print in full too', () => {
    const pdf = generateJobRunSheetPDF(
      sheet({}, { scope_of_work: lines('Scope', 70), add_ons_sold: lines('Addon', 12), accessories: lines('Acc', 12) })
    )
    const t = text(pdf)
    expect(pages(pdf)).toBeGreaterThanOrEqual(2)
    expect(t).toContain('(Scope line 70)')
    expect(t).toContain('(Addon line 12)')
    expect(t).toContain('(Acc line 12)')
    expect(t).not.toContain('NO ROOM TO PRINT')
  })

  it('a note over 6 lines that fits on page 1 is no longer cut', () => {
    const pdf = generateJobRunSheetPDF(sheet({ headsUp: [{ label: null, body: lines('Seven', 9) }] }))
    expect(text(pdf)).toContain('(Seven line 9)')
  })
})

describe('job run sheet PDF foot follows the company profile', () => {
  const roofWords = ['tear-off', 'Decking', 'Underlayment', 'pipe boots', 'Ridge', 'Magnet', 'Squares installed']
  it('roofing / no profile fields keep today\'s checklist and sign-off', () => {
    const t = text(generateJobRunSheetPDF(sheet({}, {})))
    for (const w of ['Decking after tear-off', 'Underlayment + I&W', 'Magnet sweep done', 'Squares installed']) expect(t).toContain(w)
    const explicit = text(generateJobRunSheetPDF(sheet({ photoChecklist: RUN_SHEET_FOOT.roofing.photoChecklist, signoffLabel: RUN_SHEET_FOOT.roofing.signoffLabel }, {})))
    const noId = (x: string) => x.replace(/\/ID \[[^\]]*\]/g, '').replace(/\/CreationDate \([^)]*\)/g, '')
    expect(noId(explicit)).toBe(noId(t))
  })
  it('a non-roofing company gets the generic checklist and Hours on site', () => {
    const t = text(generateJobRunSheetPDF(sheet({ photoChecklist: RUN_SHEET_FOOT.other.photoChecklist, signoffLabel: RUN_SHEET_FOOT.other.signoffLabel }, {})))
    for (const w of ['Before photos', 'After photos', 'Work area cleaned up', 'Customer walkthrough done', 'Hours on site']) expect(t).toContain(w)
    for (const w of roofWords) expect(t).not.toContain(w)
  })
})
