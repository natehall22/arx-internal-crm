import { leadVisitState } from '@/lib/lead-visit'

const lead = { status: 'inspection', inspection_scheduled_for: '2026-12-29T19:00:00Z' }
const appt = (status: string, id = status) => ({ id, status, scheduled_for: '2026-12-29T19:00:00Z' })

test('a cancelled visit can be booked again: nothing to log, no booked time, no active slot', () => {
  expect(leadVisitState([appt('cancelled')], lead, false)).toEqual({ active: undefined, bookedFor: null, waitingOnOutcome: false, logVisit: null })
})

test('the log link skips the cancelled visit', () => {
  expect(leadVisitState([appt('cancelled'), appt('scheduled')], lead, false)).toMatchObject({ waitingOnOutcome: true, logVisit: { id: 'scheduled' } })
})

test('an inspection lead with no appointment still asks for the result, with no active slot (Book stays)', () => {
  expect(leadVisitState([], { status: 'inspection' }, false)).toEqual({ active: undefined, bookedFor: null, waitingOnOutcome: true, logVisit: null })
})
