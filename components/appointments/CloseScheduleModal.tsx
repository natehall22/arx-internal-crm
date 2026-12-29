'use client'

import { useState, useEffect, type ReactNode } from 'react'
import { timeZoneLabel } from '@/lib/timezone'

type TimeSlot = {
  time: string
  display: string
  available: boolean
  /** From team availability API — closers free in round-robin pool at this slot */
  availableClosers?: number
}

export type CloseScheduleConfirm = {
  /** Local datetime string YYYY-MM-DDTHH:MM (same as canvass availability API) */
  scheduledLocal: string
  timezone: string
  useRoundRobin: boolean
  teamId?: string
  closerUserId?: string
}

type Props = {
  open: boolean
  onClose: () => void
  onConfirm: (params: CloseScheduleConfirm) => void
  /** Duration passed to canvass availability APIs */
  closeDurationMinutes: number
  users: Array<{ id: string; full_name: string; has_calendar?: boolean }>
  teams: Array<{ id: string; name: string }>
  modalTitle?: string
  /** Replaces default intro copy (appointment type wording) */
  intro?: ReactNode
  summaryHint?: string
  /** On team slots, label how many queue members can take the appointment */
  showAvailableCloserCounts?: boolean
  /**
   * Which `appointment_types` row the slots are for, so the availability API applies
   * the same per-type buffer (Admin → Scheduling) that booking will enforce. Must match
   * the kind the submitting endpoint uses, or the picker offers slots booking rejects.
   */
  slotKind?: 'inspection' | 'close' | 'follow_up' | 'insurance_follow_up'
  /** Who is picked when it opens (the person who ran the last visit). Ignored when they are not in the list. */
  initialCloserId?: string | null
  /** The booking is on its way: the button waits. */
  busy?: boolean
}

export default function CloseScheduleModal({
  open,
  onClose,
  onConfirm,
  closeDurationMinutes,
  users,
  teams,
  modalTitle = 'Schedule close appointment',
  intro,
  summaryHint,
  showAvailableCloserCounts = false,
  slotKind = 'inspection',
  initialCloserId = null,
  busy = false,
}: Props) {
  const [selectedCloser, setSelectedCloser] = useState(() => (initialCloserId && users.some((u) => u.id === initialCloserId) ? initialCloserId : ''))
  const [selectedDate, setSelectedDate] = useState('')
  const [selectedTime, setSelectedTime] = useState('')
  const [timeSlots, setTimeSlots] = useState<TimeSlot[]>([])
  const [loadingSlots, setLoadingSlots] = useState(false)
  const [slotsError, setSlotsError] = useState<string | null>(null)
  const [calendarNotice, setCalendarNotice] = useState<'reconnect' | 'unknown' | null>(null)
  const [closerTimezone, setCloserTimezone] = useState('America/New_York')

  useEffect(() => {
    if (!open) {
      setSelectedCloser('')
      setSelectedDate('')
      setSelectedTime('')
      setTimeSlots([])
      setSlotsError(null)
    }
  }, [open])

  useEffect(() => {
    if (selectedCloser && selectedDate && open) {
      setSlotsError(null)
      loadTimeSlots(selectedCloser, selectedDate)
    } else {
      setTimeSlots([])
      setSlotsError(null)
    }
  }, [selectedCloser, selectedDate, open, closeDurationMinutes])

  useEffect(() => {
    setSelectedDate('')
    setSelectedTime('')
    setTimeSlots([])
  }, [selectedCloser])

  const getDateOptions = () => {
    const formatLocalYmd = (date: Date) => {
      const y = date.getFullYear()
      const m = String(date.getMonth() + 1).padStart(2, '0')
      const d = String(date.getDate()).padStart(2, '0')
      return `${y}-${m}-${d}`
    }

    const dates: { value: string; label: string }[] = []
    const today = new Date()
    for (let i = 0; i < 7; i++) {
      const date = new Date(today)
      date.setDate(today.getDate() + i)
      dates.push({
        value: formatLocalYmd(date),
        label:
          i === 0
            ? 'Today'
            : i === 1
              ? 'Tomorrow'
              : date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }),
      })
    }
    return dates
  }

  const loadTimeSlots = async (closerOrTeamId: string, date: string, isRetry = false) => {
    setLoadingSlots(true)
    setSlotsError(null)
    setCalendarNotice(null)
    try {
      let res: Response
      const d = closeDurationMinutes
      if (closerOrTeamId.startsWith('team:')) {
        const teamId = closerOrTeamId.replace('team:', '')
        res = await fetch(`/api/canvass/team-availability?team_id=${teamId}&date=${date}&duration=${d}&slot_kind=${slotKind}`)
      } else {
        res = await fetch(`/api/canvass/availability?closer_id=${closerOrTeamId}&date=${date}&duration=${d}&slot_kind=${slotKind}`)
      }

      if (res.ok) {
        const data = await res.json()
        const slots = data.slots || []
        setTimeSlots(slots)
        setCalendarNotice(data.calendarNeedsReconnect ? 'reconnect' : data.calendarUnknown ? 'unknown' : null)
        setCloserTimezone(data.timezone || 'America/New_York')
        if (slots.length === 0 && !isRetry && data.hasCalendar !== false) {
          await new Promise((r) => setTimeout(r, 800))
          await loadTimeSlots(closerOrTeamId, date, true)
        }
      } else {
        const errData = await res.json().catch(() => ({}))
        setSlotsError((errData as { error?: string }).error || `Failed to load (${res.status})`)
        setTimeSlots([])
      }
    } catch {
      setSlotsError('Network error. Try again.')
      setTimeSlots([])
    } finally {
      setLoadingSlots(false)
    }
  }

  const handleConfirm = () => {
    if (!selectedTime || !selectedCloser) return

    if (selectedCloser.startsWith('team:')) {
      onConfirm({
        scheduledLocal: selectedTime,
        timezone: closerTimezone,
        useRoundRobin: true,
        teamId: selectedCloser.replace('team:', ''),
      })
      return
    }

    onConfirm({
      scheduledLocal: selectedTime,
      timezone: closerTimezone,
      useRoundRobin: false,
      closerUserId: selectedCloser,
    })
  }

  const hasTeams = teams.length > 0
  const hasUsers = users.length > 0

  if (!open) return null

  return (
    <div className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4">
      <div className="bg-white w-full sm:max-w-lg sm:rounded-2xl rounded-t-2xl max-h-[90vh] overflow-hidden flex flex-col shadow-xl">
        <div className="px-4 py-3 border-b flex items-center justify-between bg-gray-50">
          <h2 className="font-semibold text-lg text-gray-900">{modalTitle}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="-mr-2 inline-flex min-h-[44px] min-w-[44px] items-center justify-center text-gray-600 hover:text-gray-900">
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {intro !== undefined ? (
            <div className="text-sm text-ink">{intro}</div>
          ) : (
            <p className="text-sm text-ink">Pick who goes, then a time.</p>
          )}

          {!hasTeams && !hasUsers && (
            <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-3">
              No teams or closers loaded. Ask an admin to configure teams and users who can receive appointments.
            </p>
          )}

          {(hasTeams || hasUsers) && (
            <>
              <div>
                <label className="block text-sm font-medium text-gray-900 mb-2">Assign to</label>
                <select
                  value={selectedCloser}
                  onChange={(e) => setSelectedCloser(e.target.value)}
                  className="w-full px-4 py-3 border rounded-xl bg-white text-gray-900 focus:ring-2 focus:ring-brand-600"
                >
                  <option value="">Select team or closer…</option>
                  {hasTeams && (
                    <optgroup label="Teams (round-robin)">
                      {teams.map((team) => (
                        <option key={`team:${team.id}`} value={`team:${team.id}`}>
                          {team.name} (auto-assign)
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {hasUsers && (
                    <optgroup label="Individual closers">
                      {users.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.full_name} {u.has_calendar ? '✓' : '(no calendar)'}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </div>

              {selectedCloser && (
                <div>
                  <label className="block text-sm font-medium text-gray-900 mb-2">Date</label>
                  <div className="flex gap-2 overflow-x-auto pb-2">
                    {getDateOptions().map((date) => (
                      <button
                        key={date.value}
                        type="button"
                        onClick={() => setSelectedDate(date.value)}
                        className={`min-h-tap flex-shrink-0 px-4 py-2 rounded-lg border text-sm font-medium ${
                          selectedDate === date.value
                            ? 'border-brand-600 bg-brand-50 text-brand-800'
                            : 'border-gray-200 bg-white text-gray-900'
                        }`}
                      >
                        {date.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {selectedDate && (
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label className="block text-sm font-medium text-gray-900">
                      Time ({timeZoneLabel(closerTimezone)})
                    </label>
                    {!loadingSlots && selectedCloser && (
                      <button
                        type="button"
                        onClick={() => loadTimeSlots(selectedCloser, selectedDate)}
                        className="inline-flex min-h-tap items-center px-2 text-sm text-brand-700 hover:text-brand-800 font-medium"
                      >
                        Refresh
                      </button>
                    )}
                  </div>
                  {calendarNotice && (
                    <p className="mb-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-medium text-gray-900">
                      {calendarNotice === 'reconnect'
                        ? "This person's calendar needs reconnecting \u2014 times may be wrong"
                        : "Couldn't read this person's calendar \u2014 tap Refresh"}
                    </p>
                  )}
                  {loadingSlots ? (
                    <div className="flex items-center justify-center py-6 text-gray-700 text-sm">
                      Loading available times…
                    </div>
                  ) : slotsError ? (
                    <div className="py-3 px-3 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-800">
                      {slotsError}
                    </div>
                  ) : timeSlots.length > 0 ? (
                    <div className="grid grid-cols-3 gap-2 max-h-48 overflow-y-auto">
                      {timeSlots.map((slot) => (
                        <button
                          key={slot.time}
                          type="button"
                          disabled={!slot.available}
                          onClick={() => setSelectedTime(slot.time)}
                          className={`min-h-tap px-3 py-2 rounded-lg text-sm font-medium ${
                            selectedTime === slot.time
                              ? 'bg-brand-700 text-white'
                              : slot.available
                                ? 'bg-white border border-gray-200 text-gray-900 hover:border-brand-200'
                                : 'bg-gray-100 text-gray-600 cursor-not-allowed'
                          }`}
                        >
                          <span className="flex flex-col items-center gap-0.5">
                            <span>{slot.display}</span>
                            {showAvailableCloserCounts &&
                              selectedCloser.startsWith('team:') &&
                              slot.available &&
                              typeof slot.availableClosers === 'number' && (
                                <span
                                  className={`text-sm font-normal leading-tight ${
                                    selectedTime === slot.time ? 'text-white/90' : 'text-gray-700'
                                  }`}
                                >
                                  {slot.availableClosers} avail.
                                </span>
                              )}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-gray-700 text-center py-4">No slots. Try another date or Refresh.</p>
                  )}
                </div>
              )}

              {selectedTime && (
                <div className="bg-green-50 border border-green-200 rounded-xl p-3 text-sm text-green-800">
                  {summaryHint ||
                    'Close will be booked for the selected slot using your choice above.'}
                </div>
              )}
            </>
          )}
        </div>

        <div className="p-4 border-t bg-gray-50 flex gap-3">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 py-3 rounded-xl font-medium border border-gray-300 text-gray-700 hover:bg-gray-100"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!selectedTime || !selectedCloser || busy}
            onClick={handleConfirm}
            className="flex-1 py-3 rounded-xl font-semibold bg-brand-700 text-white disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400 disabled:cursor-not-allowed hover:bg-brand-800"
          >
            {busy ? 'Booking…' : 'Use this slot'}
          </button>
        </div>
      </div>
    </div>
  )
}
