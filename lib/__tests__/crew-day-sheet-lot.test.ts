/** @jest-environment node */
/** The printed truck sheet heads a lot stop with the whole lot number, wraps long names and prints a builder's full name. */
import { generateCrewDaySheetPDF, type CrewDaySheetData } from '@/lib/pdf/crew-day-sheet'

const stop = { stop: 1, firstName: 'DR Horton', address: '88 Station Blvd', what: 'Grading', accessNotes: null, notes: null, checklist: [], collectCents: null, load: [], loadUnread: false, beds: null, machines: [] }

it('prints the lot, the whole long development name over more lines, and the builder in full', () => {
  const under = 'The Reserve at Wakulla Station North Phase Three Townhomes and Villas by the Springs · DR Horton'
  const data = { companyName: 'Co', crewName: 'Crew', dateLabel: 'Mon, Nov 9', officeNote: null, load: [], beds: null, machines: [], visits: [{ ...stop, lot: { lead: 'Lot 204', under } }] } as CrewDaySheetData
  const text = generateCrewDaySheetPDF(data).toString('latin1')
  expect(text).toContain('(Lot 204)')
  for (const word of ['Reserve', 'Springs', 'DR Horton']) expect(text).toContain(word)
  expect(text).not.toContain('…')
})
