/** @jest-environment node */
/** Security audit M1 (2026-12-22): no route hands the person's sign-in token to page JavaScript. */
import { readFileSync } from 'fs'
import path from 'path'

const read = (p: string) => readFileSync(path.join(__dirname, '../..', p), 'utf8')

test('calendar and appointments routes never put access_token in a response', () => {
  for (const f of ['app/api/calendar/profile/route.ts', 'app/api/calendar/data/route.ts', 'app/api/appointments/route.ts', 'lib/calendar-profile.ts']) {
    expect(read(f)).not.toMatch(/access_token\s*:/)
  }
})

test('calendar screens no longer build a Supabase client from a token in the page', () => {
  for (const f of ['components/appointments/CalendarView.tsx', 'components/appointments/AppointmentsList.tsx', 'components/calendar/TeamLaneView.tsx']) {
    expect(read(f)).not.toMatch(/access_token/)
  }
})
