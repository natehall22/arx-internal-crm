'use client'

import { useRouter } from 'next/navigation'
import { useRef, useState } from 'react'

import { buttonVariants } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { toast } from '@/components/ui/toast'
import { CHECKUP_OVERLAP_FLAG, windowLabel } from '@/lib/checkup-booking'
import { patchCheckup } from '@/lib/checkups-client'
import { formatDateWeekday } from '@/lib/format'

export type BookingPerson = { id: string; name: string }

export type BookingCheckup = {
  id: string
  kind: 'inspection' | 'touch'
  status: 'due' | 'booked' | 'done' | 'declined' | 'unreachable'
  label: string
  booked_for: string | null
  booked_start?: string | null
  booked_end?: string | null
  booked_user_id?: string | null
  assigned_user_id: string | null
  bookedUserName?: string | null
  assigneeName?: string | null
  onCalendar?: boolean
  calendar_error?: string | null
}

const BTN = 'inline-flex h-11 items-center rounded-ui border border-gray-300 bg-white px-4 text-sm font-semibold text-[#2c2c2a]'

/**
 * Schedule / Reschedule / Cancel a checkup visit, with its calendar state. One component for /ops/checkups and the Customer File
 * card; both go through PATCH /api/ops/checkups/[id], which calls the one writer (lib/checkups.ts scheduleCheckup).
 */
export default function CheckupBooking({ c, people, today, tzLabel, inline = false }: { c: BookingCheckup; people: BookingPerson[]; today: string; tzLabel: string; /** Buttons only, joining the caller's row: its row already says when the visit is and whether it is on the calendar. */ inline?: boolean }) {
  const router = useRouter()
  const busyRef = useRef(false) // set on the tap itself: state arrives too late to stop a double tap
  const [busy, setBusy] = useState(false)
  const [sheet, setSheet] = useState<null | 'book' | 'cancel'>(null)
  const [date, setDate] = useState(c.booked_for ?? today)
  const [start, setStart] = useState(c.booked_start?.slice(0, 5) ?? '09:00')
  const [end, setEnd] = useState(c.booked_end?.slice(0, 5) ?? '11:00')
  // The default must be one of the listed options: the booked / assigned person if they are listed, else the company calendar.
  const [who, setWho] = useState(() => {
    const dflt = c.booked_user_id ?? (c.status === 'booked' ? null : c.assigned_user_id)
    return dflt && people.some((p) => p.id === dflt) ? dflt : 'company'
  })

  if (c.kind !== 'inspection' || (c.status !== 'due' && c.status !== 'booked')) return null
  const booked = c.status === 'booked'
  const btn = inline ? buttonVariants({ variant: 'secondary' }) : BTN
  const person = c.bookedUserName ?? c.assigneeName

  const run = async (payload: Record<string, unknown>, done: string) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    const r = await patchCheckup(c.id, payload)
    busyRef.current = false
    setBusy(false)
    if (!r.ok) return
    setSheet(null)
    if (r.warning) toast.error(r.warning)
    else toast.success(done)
    router.refresh()
  }

  return (
    <div className={inline ? 'contents' : 'flex flex-col gap-2'} data-testid="checkup-booking">
      {booked && !inline && (
        <div className="text-ui-sm text-[#2c2c2a]">
          <p className="font-semibold">
            {formatDateWeekday(c.booked_for)}
            {windowLabel(c.booked_start, c.booked_end) ? ` · ${windowLabel(c.booked_start, c.booked_end)}` : ''}
            {person ? ` · ${person}` : ''}
          </p>
          {c.onCalendar && c.calendar_error === CHECKUP_OVERLAP_FLAG ? (
            <p className="font-semibold text-red-800" role="status">On the calendar — {CHECKUP_OVERLAP_FLAG}</p>
          ) : c.onCalendar && !c.calendar_error ? (
            <p>On the calendar</p>
          ) : (
            <p className="font-semibold text-red-800" role="status">
              Not on calendar{c.calendar_error ? ` — ${c.calendar_error}` : ''}
            </p>
          )}
        </div>
      )}
      <div className={inline ? 'contents' : 'flex flex-wrap gap-2'}>
        {!booked && (
          <button type="button" disabled={busy} onClick={() => setSheet('book')} className={btn}>
            Schedule
          </button>
        )}
        {booked && (
          <>
            <button type="button" disabled={busy} onClick={() => setSheet('book')} className={btn}>
              Reschedule
            </button>
            {(!c.onCalendar || (!!c.calendar_error && c.calendar_error !== CHECKUP_OVERLAP_FLAG)) && (
              <button type="button" disabled={busy} onClick={() => run({ action: 'book', date: c.booked_for, startTime: c.booked_start?.slice(0, 5) ?? start, endTime: c.booked_end?.slice(0, 5) ?? end, userId: c.booked_user_id ?? 'company' }, 'Added to the calendar')} className={btn}>
                Add to calendar
              </button>
            )}
            <button type="button" disabled={busy} onClick={() => setSheet('cancel')} className={btn}>
              Cancel visit
            </button>
          </>
        )}
      </div>

      <Dialog open={sheet !== null} onOpenChange={(o) => !o && setSheet(null)}>
        {sheet === 'book' && (
          <DialogContent title={booked ? 'Reschedule the visit' : 'Schedule the visit'} description={c.label}>
            <label className="flex flex-col gap-1 text-sm font-medium text-[#2c2c2a]">
              Date
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="h-11 rounded-ui border border-gray-300 px-3 text-base text-[#2c2c2a]" />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1 text-sm font-medium text-[#2c2c2a]">
                From
                <input type="time" value={start} onChange={(e) => setStart(e.target.value)} className="h-11 rounded-ui border border-gray-300 px-3 text-base text-[#2c2c2a]" />
              </label>
              <label className="flex flex-col gap-1 text-sm font-medium text-[#2c2c2a]">
                To
                <input type="time" value={end} onChange={(e) => setEnd(e.target.value)} className="h-11 rounded-ui border border-gray-300 px-3 text-base text-[#2c2c2a]" />
              </label>
            </div>
            {tzLabel && <p className="text-ui-sm text-[#2c2c2a]">Times are {tzLabel}.</p>}
            <label className="flex flex-col gap-1 text-sm font-medium text-[#2c2c2a]">
              Who does it
              <select value={who} onChange={(e) => setWho(e.target.value)} className="h-11 rounded-ui border border-gray-300 bg-white px-3 text-base text-[#2c2c2a]">
                <option value="company">Company calendar</option>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              disabled={busy || !date || !start || !end}
              onClick={() => run({ action: 'book', date, startTime: start, endTime: end, userId: who }, booked ? 'Rescheduled' : 'Scheduled')}
              className="inline-flex h-12 items-center justify-center rounded-ui bg-[#2c2c2a] px-4 text-base font-semibold text-white"
            >
              {booked ? 'Save new time' : 'Schedule visit'}
            </button>
          </DialogContent>
        )}
        {sheet === 'cancel' && (
          <DialogContent title="Cancel this visit?" description={c.label}>
            <p className="text-ui-base text-[#2c2c2a]">The visit comes off the calendar and the checkup goes back to due.</p>
            <button type="button" disabled={busy} onClick={() => run({ action: 'cancel_booking' }, 'Visit cancelled')} className="inline-flex h-12 items-center justify-center rounded-ui bg-[#2c2c2a] px-4 text-base font-semibold text-white">
              Cancel visit
            </button>
            <button type="button" disabled={busy} onClick={() => setSheet(null)} className="inline-flex h-12 items-center justify-center rounded-ui border border-gray-300 bg-white px-4 text-base font-semibold text-[#2c2c2a]">
              Keep it
            </button>
          </DialogContent>
        )}
      </Dialog>
    </div>
  )
}
