'use client'

import { useState, useEffect, useRef, useMemo } from 'react'
import { getInspectionSubmitCooldownRemainingMs } from '../lib/inspectionSubmitCooldown'
import type { CanvassPin } from '../page'
import { lookupPinStorm, type WeatherContext } from '../lib/weather-overlay'
import StormCard from './StormCard'
import SoftWashSell from './SoftWashSell'
import FollowUpSection from './FollowUpSection'
import { useBackToClose } from '../lib/useBackToClose'
import { orgTimeZone, timeZoneLabel, ymdInZone } from '@/lib/timezone'
import {
  addDaysYmd,
  buildQuickTimes,
  missingBookingFields,
  pickDefaultAssignee,
  pinDefaultAssigneeKey,
  quickDayLabel,
  type PinBookingField,
  type QuickTime,
} from '@/lib/canvass-pin-scheduling'

/** Days of "next open times" to look through (one availability call per day, in order, stops once enough are found). */
const QUICK_TIME_DAYS = 4
const QUICK_TIME_COUNT = 6

/** Outcome date in the company's time zone (the API sends it), never the phone's. */
function outcomeDay(iso: string, zone: string | null | undefined): string {
  try {
    return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: zone || undefined })
  } catch {
    return ''
  }
}

// Disposition config from admin settings
interface DispositionConfig {
  id: string
  label: string
  color: string
  active?: boolean
}

interface Props {
  pin: CanvassPin | null
  location: { lat: number; lng: number } | null
  prefillAddress?: string
  onSave: (data: Partial<CanvassPin> & { 
    schedule_inspection?: boolean
    closer_user_id?: string
    inspection_scheduled_for?: string
  }) => void | Promise<void>
  onDelete?: (pinId: string) => void
  onClose: () => void
  users?: Array<{ id: string; full_name: string; has_calendar?: boolean }>
  teams?: Array<{ id: string; name: string }>
  inspectionDuration?: number
  isOnline?: boolean
  dispositions?: DispositionConfig[]
  weatherContext?: WeatherContext | null
  /** Signed-in rep + company: key for the rep's remembered "Assign To" default. */
  currentUserId?: string | null
  orgId?: string | null
  /** The company's time zone (from the canvass data API): the first guess before a closer's own zone is known. */
  companyTimeZone?: string | null
}

// Default dispositions (fallback if no admin settings)
const defaultDispositions = [
  { id: 'hot_lead', label: 'Hot Lead', color: '#EF4444', icon: '🔥' },
  { id: 'go_back', label: 'Go Back', color: '#F59E0B', icon: '🔄' },
  { id: 'not_home', label: 'Not Home', color: '#9CA3AF', icon: '🏠' },
  { id: 'not_interested', label: 'Not Interested', color: '#6B7280', icon: '👎' },
  { id: 'bad_roof', label: 'Bad Roof', color: '#78716C', icon: '🏚️' },
  { id: 'renter', label: 'Renter', color: '#A1A1AA', icon: '🔑' },
]

// Icon mapping for dispositions
const dispositionIcons: Record<string, string> = {
  hot_lead: '🔥',
  go_back: '🔄',
  not_home: '🏠',
  not_interested: '👎',
  bad_roof: '🏚️',
  renter: '🔑',
  scheduled: '📅',
}

interface TimeSlot {
  time: string
  display: string
  available: boolean
}

export default function LeadModal({ 
  pin, 
  location, 
  prefillAddress, 
  onSave, 
  onDelete,
  onClose,
  users = [],
  teams = [],
  inspectionDuration = 60,
  isOnline = true,
  dispositions: dispositionsProp = [],
  weatherContext = null,
  currentUserId = null,
  orgId = null,
  companyTimeZone = null,
}: Props) {
  useBackToClose(true, onClose)
  const pinLat = pin?.lat ?? location?.lat
  const pinLng = pin?.lng ?? location?.lng
  const stormSummary = useMemo(() => {
    if (!weatherContext || pinLat == null || pinLng == null) return null
    return lookupPinStorm(weatherContext.layer, weatherContext.features, pinLat, pinLng)
  }, [weatherContext, pinLat, pinLng])

  // Use admin dispositions if available, otherwise use defaults
  const dispositions = dispositionsProp.length > 0 
    ? dispositionsProp.filter(d => d.active !== false).map(d => ({
        value: d.id,
        label: d.label,
        color: d.color,
        icon: dispositionIcons[d.id] || '📍',
      }))
    : defaultDispositions.map(d => ({
        value: d.id,
        label: d.label,
        color: d.color,
        icon: d.icon,
      }))
  const [formData, setFormData] = useState({
    first_name: '',
    last_name: '',
    phone: '',
    email: '',
    address_text: '',
    disposition: '',
    notes: '',
  })
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [geocodeFailed, setGeocodeFailed] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  /** Synchronous guard — React state can lag one frame and allow double submit. */
  const submitLockRef = useRef(false)
  
  // Scheduling state
  const [showScheduling, setShowScheduling] = useState(false)
  const [selectedCloser, setSelectedCloser] = useState('')
  const [selectedDate, setSelectedDate] = useState('')
  const [selectedTime, setSelectedTime] = useState('')
  const [timeSlots, setTimeSlots] = useState<TimeSlot[]>([])
  const [loadingSlots, setLoadingSlots] = useState(false)
  const [slotsError, setSlotsError] = useState<string | null>(null)
  const [calendarNotice, setCalendarNotice] = useState<'reconnect' | 'unknown' | null>(null)
  const [closerTimezone, setCloserTimezone] = useState(orgTimeZone(companyTimeZone))
  useEffect(() => { if (companyTimeZone) setCloserTimezone((z) => (z === orgTimeZone(null) ? orgTimeZone(companyTimeZone) : z)) }, [companyTimeZone])
  const [quickTimes, setQuickTimes] = useState<QuickTime[]>([])
  const [quickLoading, setQuickLoading] = useState(false)
  const [quickError, setQuickError] = useState(false)
  const [quickRetry, setQuickRetry] = useState(0)
  const [offlineNote, setOfflineNote] = useState(false)
  /** Newest picker request wins; an older answer landing late is dropped (closer or day changed mid-load). */
  const slotsReqRef = useRef(0)
  const retryTimerRef = useRef<{ id: ReturnType<typeof setTimeout>; resolve: () => void } | null>(null)
  const cancelRetry = () => {
    const t = retryTimerRef.current
    if (t) { clearTimeout(t.id); retryTimerRef.current = null; t.resolve() }
  }
  const [savedDefault, setSavedDefault] = useState('')
  const [fieldError, setFieldError] = useState<{ field: PinBookingField; message: string } | null>(null)
  const defaultAppliedRef = useRef(false)
  const closerRef = useRef<HTMLSelectElement>(null)
  const timeBoxRef = useRef<HTMLDivElement>(null)
  const firstRef = useRef<HTMLInputElement>(null)
  const lastRef = useRef<HTMLInputElement>(null)
  const phoneRef = useRef<HTMLInputElement>(null)
  const addressRef = useRef<HTMLInputElement>(null)
  const defaultKey = pinDefaultAssigneeKey(orgId, currentUserId)

  // The rep's remembered default (this phone only; no database column needed).
  useEffect(() => {
    if (!defaultKey) return
    try {
      setSavedDefault(window.localStorage.getItem(defaultKey) || '')
    } catch {
      /* private mode / blocked storage: no saved default */
    }
  }, [defaultKey])

  // First time scheduling opens: pre-pick the rep's default, else the team. The rep can still change it.
  useEffect(() => {
    if (!showScheduling || defaultAppliedRef.current || selectedCloser) return
    if (teams.length === 0 && users.length === 0) return
    defaultAppliedRef.current = true
    const pick = pickDefaultAssignee({ saved: savedDefault, teams, users })
    if (pick) setSelectedCloser(pick)
  }, [showScheduling, selectedCloser, savedDefault, teams, users])

  const makeMyDefault = () => {
    if (!defaultKey || !selectedCloser) return
    try {
      window.localStorage.setItem(defaultKey, selectedCloser)
    } catch {
      /* ignore */
    }
    setSavedDefault(selectedCloser)
  }

  // "Next open times": look through the next days (in order) for the chosen closer/team and offer a few one-tap chips.
  useEffect(() => {
    if (!showScheduling || !selectedCloser || !isOnline) {
      setQuickTimes([])
      setQuickLoading(false)
      setQuickError(false)
      return
    }
    let cancelled = false
    setQuickLoading(true)
    setQuickError(false)
    setQuickTimes([])
    ;(async () => {
      const days: Array<{ ymd: string; slots: TimeSlot[] }> = []
      let zone = closerTimezone
      let todayYmd = ymdInZone(new Date(), zone)
      let failed = false
      for (let i = 0; i < QUICK_TIME_DAYS; i++) {
        const ymd = addDaysYmd(todayYmd, i)
        try {
          const url = selectedCloser.startsWith('team:')
            ? `/api/canvass/team-availability?team_id=${selectedCloser.replace('team:', '')}&date=${ymd}&duration=${inspectionDuration}&slot_kind=inspection`
            : `/api/canvass/availability?closer_id=${selectedCloser}&date=${ymd}&duration=${inspectionDuration}&slot_kind=inspection`
          const res = await fetch(url)
          if (cancelled) return
          if (!res.ok) { failed = true; break }
          const data = await res.json()
          if (cancelled) return
          if (data.timezone && data.timezone !== zone) {
            zone = data.timezone
            todayYmd = ymdInZone(new Date(), zone)
            setCloserTimezone(zone)
          }
          days.push({ ymd, slots: data.slots || [] })
        } catch {
          failed = true
          break
        }
        if (buildQuickTimes(days, todayYmd, QUICK_TIME_COUNT).length >= QUICK_TIME_COUNT) break
      }
      if (cancelled) return
      const found = buildQuickTimes(days, todayYmd, QUICK_TIME_COUNT)
      setQuickTimes(found)
      setQuickError(failed && found.length === 0)
      setQuickLoading(false)
    })()
    return () => {
      cancelled = true
    }
    // closerTimezone is only the starting guess; re-running on it would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showScheduling, selectedCloser, isOnline, inspectionDuration, quickRetry])

  const pickQuickTime = (q: QuickTime) => {
    setSelectedDate(q.ymd)
    setSelectedTime(q.time)
    setFieldError(null)
  }

  useEffect(() => {
    if (pin) {
      // Parse homeowner_name into first/last (split on first space)
      const full = (pin.homeowner_name || '').trim()
      const spaceIdx = full.indexOf(' ')
      const first_name = spaceIdx > 0 ? full.slice(0, spaceIdx) : full
      const last_name = spaceIdx > 0 ? full.slice(spaceIdx + 1) : ''
      setFormData({
        first_name,
        last_name,
        phone: pin.phone || '',
        email: pin.email || '',
        address_text: pin.address_text || '',
        disposition: pin.disposition || '',
        notes: pin.notes || '',
      })
    }
  }, [pin])

  useEffect(() => {
    if (pin) return
    
    if (prefillAddress) {
      setFormData(prev => ({
        ...prev,
        address_text: prefillAddress,
      }))
    } else if (location && typeof google !== 'undefined') {
      const geocoder = new google.maps.Geocoder()
      geocoder.geocode({ location }, (results, status) => {
        if (status === 'OK' && results?.[0]) {
          setFormData(prev => ({
            ...prev,
            address_text: results[0].formatted_address,
          }))
        } else {
          setGeocodeFailed(true)
        }
      })
    }
  }, [location, pin, prefillAddress])

  // Load time slots when closer and date are selected
  useEffect(() => {
    if (selectedCloser && selectedDate && isOnline) {
      setSlotsError(null)
      loadTimeSlots(selectedCloser, selectedDate)
    } else {
      slotsReqRef.current++
      setLoadingSlots(false)
      setTimeSlots([])
      setSlotsError(null)
    }
    return () => {
      slotsReqRef.current++
      cancelRetry()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCloser, selectedDate, isOnline])

  // Reset date when closer changes
  useEffect(() => {
    setSelectedDate('')
    setSelectedTime('')
    setTimeSlots([])
  }, [selectedCloser])

  const loadTimeSlots = async (closerOrTeamId: string, date: string, isRetry = false, reqId?: number) => {
    const myReq = reqId ?? ++slotsReqRef.current
    const stale = () => slotsReqRef.current !== myReq
    if (stale()) return
    setLoadingSlots(true)
    setSlotsError(null)
    setCalendarNotice(null)
    try {
      let res: Response
      
      if (closerOrTeamId.startsWith('team:')) {
        const teamId = closerOrTeamId.replace('team:', '')
        res = await fetch(`/api/canvass/team-availability?team_id=${teamId}&date=${date}&duration=${inspectionDuration}&slot_kind=inspection`)
      } else {
        res = await fetch(`/api/canvass/availability?closer_id=${closerOrTeamId}&date=${date}&duration=${inspectionDuration}&slot_kind=inspection`)
      }
      
      if (stale()) return
      if (res.ok) {
        const data = await res.json()
        if (stale()) return
        const slots = data.slots || []
        setTimeSlots(slots)
        setCalendarNotice(data.calendarNeedsReconnect ? 'reconnect' : data.calendarUnknown ? 'unknown' : null)
        setCloserTimezone(orgTimeZone(data.timezone || companyTimeZone))
        if (slots.length === 0 && !isRetry && data.hasCalendar !== false) {
          // First attempt returned empty - retry once after short delay (fixes cold-start / auth race)
          await new Promise<void>((resolve) => {
            retryTimerRef.current = { id: setTimeout(() => { retryTimerRef.current = null; resolve() }, 800), resolve }
          })
          await loadTimeSlots(closerOrTeamId, date, true, myReq)
          return
        }
      } else {
        const errData = await res.json().catch(() => ({}))
        if (stale()) return
        const msg = errData.error || `Failed to load (${res.status})`
        setSlotsError(msg)
        setTimeSlots([])
      }
    } catch (error) {
      if (stale()) return
      console.error('Failed to load time slots:', error)
      setSlotsError('Network error. Tap Refresh to retry.')
      setTimeSlots([])
    } finally {
      if (!stale()) setLoadingSlots(false)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (isSaving || submitLockRef.current) return

    const homeowner_name = [formData.first_name.trim(), formData.last_name.trim()].filter(Boolean).join(' ').trim() || null
    const saveData: any = {
      homeowner_name: homeowner_name || '',
      phone: formData.phone,
      email: formData.email,
      address_text: formData.address_text,
      disposition: formData.disposition,
      notes: formData.notes,
    }

    if (showScheduling) {
      const missing = missingBookingFields({
        closer: selectedCloser,
        time: selectedTime,
        first_name: formData.first_name,
        last_name: formData.last_name,
        phone: formData.phone,
        address: formData.address_text,
      })
      if (!isOnline) {
        setOfflineNote(true)
        return
      }
      if (missing.length > 0) {
        const first = missing[0]
        setFieldError(first)
        const target =
          first.field === 'closer' ? closerRef.current
          : first.field === 'time' ? timeBoxRef.current
          : first.field === 'first_name' ? firstRef.current
          : first.field === 'last_name' ? lastRef.current
          : first.field === 'phone' ? phoneRef.current
          : addressRef.current
        target?.scrollIntoView({ behavior: 'smooth', block: 'center' })
        if (first.field !== 'time') target?.focus({ preventScroll: true })
        return
      }
      const remaining = getInspectionSubmitCooldownRemainingMs()
      if (remaining > 0) {
        const secs = Math.max(1, Math.ceil(remaining / 1000))
        alert(
          `Please wait ${secs}s before scheduling another inspection (helps prevent duplicate bookings).`
        )
        return
      }
      saveData.schedule_inspection = true
      saveData.closer_user_id = selectedCloser
      saveData.inspection_scheduled_for = selectedTime
    }

    submitLockRef.current = true
    setIsSaving(true)
    try {
      await onSave(saveData)
    } finally {
      submitLockRef.current = false
      setIsSaving(false)
    }
  }

  const handleDispositionSelect = (value: string) => {
    setFormData(prev => ({ ...prev, disposition: value }))
    // Auto-show scheduling for hot leads (never with no signal: booking needs a connection, and the result must still save)
    if (value === 'hot_lead' && !showScheduling && isOnline) {
      setShowScheduling(true)
    }
  }

  const handleDelete = async () => {
    if (!pin?.id || !onDelete) return
    setIsDeleting(true)
    try {
      await onDelete(pin.id)
    } finally {
      setIsDeleting(false)
      setShowDeleteConfirm(false)
    }
  }

  // Next 7 days in the closer's / company zone (never the phone clock), so the chip's day lines up with a button here.
  const getDateOptions = () => {
    const todayYmd = ymdInZone(new Date(), closerTimezone)
    return Array.from({ length: 7 }, (_, i) => {
      const value = addDaysYmd(todayYmd, i)
      return { value, label: quickDayLabel(value, todayYmd) }
    })
  }

  /** Red line under the first thing a booking still needs (only after the rep tried to book). */
  const missingNow = showScheduling
    ? missingBookingFields({
        closer: selectedCloser,
        time: selectedTime,
        first_name: formData.first_name,
        last_name: formData.last_name,
        phone: formData.phone,
        address: formData.address_text,
      })
    : []
  const errorFor = (f: PinBookingField) =>
    fieldError && fieldError.field === f && missingNow.some((m) => m.field === f) ? (
      <p className="mt-1 text-sm font-semibold text-red-700" role="alert">{fieldError.message}</p>
    ) : null

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-end justify-center">
      <div className="bg-white w-full max-w-lg rounded-t-2xl max-h-[90dvh] overflow-hidden flex flex-col animate-slide-up">
        {/* Header */}
        <div className="px-4 py-3 border-b flex items-center justify-between bg-gray-50">
          <h2 className="font-semibold text-lg">
            {pin ? 'Edit Pin' : 'New Pin'}
          </h2>
          <button
            onClick={onClose}
            className="p-2 -mr-2 text-gray-600 hover:text-gray-900"
          >
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Pinned address: reps confirm the house number against the pin */}
        {(() => {
          const full = (formData.address_text || '').trim()
          const comma = full.indexOf(',')
          const street = comma === -1 ? full : full.slice(0, comma).trim()
          const rest = comma === -1 ? '' : full.slice(comma + 1).trim()
          const m = street.match(/^(\d+\S*)\s+(.+)$/)
          return (
            <div className="px-4 py-2 border-b bg-white text-gray-900 flex items-center gap-3">
              <div className="min-w-0 flex-1">
              {street ? (
                <>
                  <p className="leading-tight break-words">
                    {m ? (
                      <>
                        <span className="text-3xl font-extrabold mr-2">{m[1]}</span>
                        <span className="text-lg font-semibold">{m[2]}</span>
                      </>
                    ) : (
                      <span className="text-lg font-bold">{street}</span>
                    )}
                  </p>
                  {rest && <p className="text-xs text-gray-900">{rest}</p>}
                </>
              ) : (
                <p className="text-base font-semibold">
                  {pin || geocodeFailed ? 'No address' : 'Finding address…'}
                </p>
              )}
              </div>
              {/* Quick save up top (owner, 2026-12-21). While scheduling it is the Book button; if something is missing, tapping it jumps to that field. */}
              <button
                type="submit"
                form="lead-pin-form"
                disabled={isSaving}
                className={`shrink-0 min-h-[44px] min-w-[88px] px-4 rounded-xl font-semibold text-base ${
                  isSaving ? 'bg-gray-300 text-gray-900 cursor-not-allowed' : showScheduling ? 'bg-green-600 text-white active:bg-green-700' : 'bg-indigo-600 text-white active:bg-indigo-700'
                }`}
              >
                {isSaving ? 'Saving…' : showScheduling ? 'Book' : pin ? 'Update' : 'Save'}
              </button>
            </div>
          )
        })()}

        {/* Form */}
        <form id="lead-pin-form" onSubmit={handleSubmit} className="flex-1 overflow-y-auto">
          <div className="p-4 space-y-4">
            {offlineNote && !isOnline && (
              <div className="rounded-xl border-2 border-red-700 bg-white p-3">
                <p className="text-base font-semibold text-red-700" role="alert">Not booked. You&apos;re offline, and booking an appointment needs a connection.</p>
                {showScheduling && (
                  // The booking switch is hidden with no signal, so this is the way out.
                  <button
                    type="button"
                    onClick={() => setShowScheduling(false)}
                    className="mt-2 min-h-[48px] w-full rounded-lg border-2 border-gray-900 bg-white px-4 text-base font-semibold text-gray-900"
                  >
                    Continue without booking
                  </button>
                )}
              </div>
            )}
            {pin && !pin.synced && (
              <p className="rounded-xl border-2 border-amber-500 bg-white p-3 text-base font-semibold text-gray-900" role="status" data-testid="pin-waiting">
                {pin.sync_error ? `Not saved. ${pin.sync_error.message}` : 'Waiting to send. It saves when you have signal.'}
              </p>
            )}
            {stormSummary && stormSummary.kind !== 'none' && (
              <StormCard summary={stormSummary} />
            )}
            {stormSummary && stormSummary.kind === 'none' && weatherContext && (
              <StormCard summary={stormSummary} showNoneCase />
            )}

            {/* Show previous knock info when editing an existing pin */}
            {pin && pin.created_at && (
              <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl">
                <div className="flex items-start gap-2">
                  <span className="text-blue-600 mt-0.5">🚪</span>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-medium text-blue-700 uppercase tracking-wide mb-1">Last Knock</p>
                    <p className="text-sm text-blue-900">
                      {new Date(pin.updated_at || pin.created_at).toLocaleDateString('en-US', { 
                        weekday: 'short',
                        month: 'short', 
                        day: 'numeric',
                        year: 'numeric'
                      })} at {new Date(pin.updated_at || pin.created_at).toLocaleTimeString('en-US', { 
                        hour: 'numeric', 
                        minute: '2-digit',
                        hour12: true 
                      })}
                    </p>
                    {pin.owner_name && (
                      <p className="text-sm text-blue-700 mt-1">
                        <span className="font-medium">Setter:</span> {pin.owner_name}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* What happened at the appointment (inspection / close), so a rep at the door sees it at a glance */}
            {pin && (pin.inspection_outcome_label || pin.close_outcome_label) && (
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl" data-testid="canvass-appointment-outcome">
                <p className="text-xs font-medium text-emerald-900 uppercase tracking-wide mb-1">Appointment outcome</p>
                {pin.inspection_outcome_label && (
                  <p className="text-sm text-gray-900">
                    <span className="font-semibold">{pin.inspection_outcome_label}</span>
                    {pin.inspection_outcome_at && ` · ${outcomeDay(pin.inspection_outcome_at, pin.outcome_time_zone)}`}
                    {pin.inspection_outcome_by && ` · ${pin.inspection_outcome_by}`}
                  </p>
                )}
                {pin.close_outcome_label && (
                  <p className="text-sm text-gray-900">
                    Close: <span className="font-semibold">{pin.close_outcome_label}</span>
                    {pin.close_outcome_at && ` · ${outcomeDay(pin.close_outcome_at, pin.outcome_time_zone)}`}
                  </p>
                )}
              </div>
            )}

            {/* Show existing notes prominently when editing */}
            {pin && pin.notes && (
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl">
                <div className="flex items-start gap-2">
                  <span className="text-amber-600 mt-0.5">📝</span>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-medium text-amber-700 uppercase tracking-wide mb-1">Previous Notes</p>
                    <p className="text-sm text-amber-900 whitespace-pre-wrap">{pin.notes}</p>
                  </div>
                </div>
              </div>
            )}

            {/* Quick Disposition Buttons */}
            <div>
              <label className="block text-sm font-medium text-gray-900 mb-2">
                Disposition
              </label>
              <div className="grid grid-cols-3 gap-2">
                {dispositions.map((d) => (
                  <button
                    key={d.value}
                    type="button"
                    onClick={() => handleDispositionSelect(d.value)}
                    className={`p-3 rounded-xl border-2 text-center transition-all relative ${
                      formData.disposition === d.value
                        ? 'border-indigo-500 bg-indigo-50'
                        : 'border-gray-200 hover:border-gray-300'
                    }`}
                  >
                    <span 
                      className="absolute top-2 right-2 w-3 h-3 rounded-full"
                      style={{ backgroundColor: d.color }}
                    ></span>
                    <span className="text-2xl block mb-1">{d.icon}</span>
                    <span className="text-xs font-medium text-gray-900">{d.label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-900 mb-1">
                Notes
              </label>
              <textarea
                value={formData.notes}
                onChange={(e) => setFormData(prev => ({ ...prev, notes: e.target.value }))}
                className="w-full px-4 py-3 border rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 resize-none"
                rows={2}
                placeholder="Additional notes..."
              />
            </div>

            <FollowUpSection leadId={pin?.id} disposition={formData.disposition} savedDisposition={pin?.disposition} isOnline={isOnline} />

            {/* Schedule Inspection Toggle */}
            {isOnline && (users.length > 0 || teams.length > 0) && (
              <div className="border-t pt-4">
                <button
                  type="button"
                  onClick={() => setShowScheduling(!showScheduling)}
                  className={`w-full py-3 px-4 rounded-xl border-2 flex items-center justify-between ${
                    showScheduling ? 'border-green-500 bg-green-50' : 'border-gray-200'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <span className="text-xl">📅</span>
                    <span className="font-medium text-gray-900">Schedule Inspection</span>
                  </div>
                  <div className={`w-12 h-7 rounded-full transition-colors ${showScheduling ? 'bg-green-500' : 'bg-gray-300'}`}>
                    <div className={`w-5 h-5 bg-white rounded-full mt-1 transition-transform ${showScheduling ? 'translate-x-6' : 'translate-x-1'}`} />
                  </div>
                </button>
              </div>
            )}

            {/* Scheduling Section */}
            {showScheduling && (
              <div className="space-y-4 bg-gray-50 -mx-4 px-4 py-4">
                {/* Closer Selection */}
                <div>
                  <label className="block text-sm font-medium text-gray-900 mb-2">
                    Assign To
                  </label>
                  <select
                    ref={closerRef}
                    value={selectedCloser}
                    onChange={(e) => { setSelectedCloser(e.target.value); setFieldError(null) }}
                    className="w-full px-4 py-3 border rounded-xl bg-white text-gray-900 focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value="">Select closer or team...</option>
                    {teams.length > 0 && (
                      <optgroup label="Teams (Round-Robin)">
                        {teams.map(team => (
                          <option key={`team:${team.id}`} value={`team:${team.id}`}>
                            {team.name} (Auto-assign)
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {users.length > 0 && (
                      <optgroup label="Individual Closers">
                        {users.map(user => (
                          <option key={user.id} value={user.id}>
                            {user.full_name} {user.has_calendar ? '✓' : '(no calendar)'}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                  {errorFor('closer')}
                  {defaultKey && selectedCloser && (
                    savedDefault === selectedCloser ? (
                      <p className="mt-1 min-h-[44px] flex items-center text-sm font-medium text-gray-900">✓ This is your default</p>
                    ) : (
                      <button
                        type="button"
                        onClick={makeMyDefault}
                        className="mt-1 min-h-[44px] text-sm font-semibold text-indigo-700 underline"
                      >
                        Make this my default
                      </button>
                    )
                  )}
                </div>

                {/* Next open times: one tap sets day + time */}
                {selectedCloser && isOnline && (
                  <div ref={timeBoxRef} tabIndex={-1} className="outline-none">
                    <label className="block text-sm font-medium text-gray-900 mb-2">
                      Next open times ({timeZoneLabel(closerTimezone)})
                    </label>
                    <div className="h-40 overflow-y-auto">
                      {quickLoading ? (
                        <div className="flex h-full items-center justify-center">
                          <div className="w-6 h-6 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" />
                          <span className="ml-2 text-sm text-gray-900">Finding open times...</span>
                        </div>
                      ) : quickTimes.length > 0 ? (
                        <div className="grid grid-cols-2 gap-2">
                          {quickTimes.map((q) => (
                            <button
                              key={q.time}
                              type="button"
                              onClick={() => pickQuickTime(q)}
                              className={`min-h-[44px] px-2 rounded-lg text-sm font-semibold ${
                                selectedTime === q.time
                                  ? 'bg-indigo-600 text-white'
                                  : 'bg-white border border-gray-300 text-gray-900 active:border-indigo-400'
                              }`}
                            >
                              {q.label}
                            </button>
                          ))}
                        </div>
                      ) : quickError ? (
                        <div className="py-2">
                          <p className="text-sm text-gray-900">Couldn&apos;t load times.</p>
                          <button type="button" onClick={() => setQuickRetry((n) => n + 1)} className="mt-1 min-h-[44px] text-sm font-semibold text-indigo-700 underline">
                            Tap to retry
                          </button>
                        </div>
                      ) : (
                        <p className="text-sm text-gray-900 py-2">No open times in the next few days. Pick another day below.</p>
                      )}
                    </div>
                    {errorFor('time')}
                  </div>
                )}

                {/* Date Selection */}
                {selectedCloser && (
                  <div>
                    <label className="block text-sm font-medium text-gray-900 mb-2">
                      Other day / time
                    </label>
                    <div className="flex gap-2 overflow-x-auto pb-2">
                      {getDateOptions().map(date => (
                        <button
                          key={date.value}
                          type="button"
                          onClick={() => { if (date.value !== selectedDate) setSelectedTime(''); setSelectedDate(date.value) }}
                          className={`flex-shrink-0 px-4 py-2 rounded-lg border text-sm font-medium ${
                            selectedDate === date.value
                              ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
                              : 'border-gray-200 bg-white text-gray-900'
                          }`}
                        >
                          {date.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Time Slots */}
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
                          className="text-sm text-indigo-600 hover:text-indigo-700 font-medium"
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
                    {/* One fixed-height box for every state (loading, error, empty, slots), so the contact fields below never
                        jump when slots arrive late (the empty-result retry lands ~1s after the modal opens; a jump then put the
                        rep's tap on First Name when they meant Phone). */}
                    <div className="h-48 overflow-y-auto">
                    {loadingSlots ? (
                      <div className="flex h-full items-center justify-center py-4">
                        <div className="w-6 h-6 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" />
                        <span className="ml-2 text-sm text-gray-700">Loading available times...</span>
                      </div>
                    ) : slotsError ? (
                      <div className="py-4 px-3 bg-amber-50 border border-amber-200 rounded-lg">
                        <p className="text-sm text-amber-800">{slotsError}</p>
                        <button
                          type="button"
                          onClick={() => loadTimeSlots(selectedCloser, selectedDate)}
                          className="mt-2 text-sm font-medium text-indigo-600 hover:text-indigo-700"
                        >
                          Tap to retry
                        </button>
                      </div>
                    ) : timeSlots.length > 0 ? (
                      <div className="grid grid-cols-3 gap-2">
                        {timeSlots.map(slot => (
                          <button
                            key={slot.time}
                            type="button"
                            disabled={!slot.available}
                            onClick={() => setSelectedTime(slot.time)}
                            className={`px-3 py-2 rounded-lg text-sm font-medium ${
                              selectedTime === slot.time
                                ? 'bg-indigo-600 text-white'
                                : slot.available
                                ? 'bg-white border border-gray-200 text-gray-900 hover:border-indigo-300'
                                : 'bg-gray-100 text-gray-600 cursor-not-allowed'
                            }`}
                          >
                            {slot.display}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="text-sm text-gray-700 text-center py-4">
                        No available time slots. Tap Refresh above to try again.
                      </p>
                    )}
                    </div>
                  </div>
                )}

                {selectedTime && (
                  <div className="bg-green-50 border border-green-200 rounded-xl p-3 flex items-center gap-2">
                    <svg className="w-5 h-5 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                    </svg>
                    <span className="text-sm text-green-800">
                      Time selected. Add the customer details below, then tap Book.
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Contact Info */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-medium text-gray-900 mb-1">
                  First Name {showScheduling && <span className="text-red-500">*</span>}
                </label>
                <input
                  ref={firstRef}
                  type="text"
                  autoComplete="off"
                  value={formData.first_name}
                  onChange={(e) => setFormData(prev => ({ ...prev, first_name: e.target.value }))}
                  className="w-full px-4 py-3 border rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                  placeholder="John"
                />
                {errorFor('first_name')}
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-900 mb-1">
                  Last Name {showScheduling && <span className="text-red-500">*</span>}
                </label>
                <input
                  ref={lastRef}
                  type="text"
                  autoComplete="off"
                  value={formData.last_name}
                  onChange={(e) => setFormData(prev => ({ ...prev, last_name: e.target.value }))}
                  className="w-full px-4 py-3 border rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                  placeholder="Smith"
                />
                {errorFor('last_name')}
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-900 mb-1">
                Phone {showScheduling && <span className="text-red-500">*</span>}
              </label>
              <input
                ref={phoneRef}
                type="tel"
                autoComplete="off"
                inputMode="tel"
                value={formData.phone}
                onChange={(e) => setFormData(prev => ({ ...prev, phone: e.target.value }))}
                className="w-full px-4 py-3 border rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                placeholder="(555) 123-4567"
              />
              {errorFor('phone')}
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-900 mb-1">
                Email
              </label>
              <input
                type="email"
                autoComplete="off"
                inputMode="email"
                value={formData.email}
                onChange={(e) => setFormData(prev => ({ ...prev, email: e.target.value }))}
                className="w-full px-4 py-3 border rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                placeholder="john@email.com"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-900 mb-1">
                Address {showScheduling && <span className="text-red-500">*</span>}
              </label>
              <input
                ref={addressRef}
                type="text"
                value={formData.address_text}
                onChange={(e) => setFormData(prev => ({ ...prev, address_text: e.target.value }))}
                className="w-full px-4 py-3 border rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                placeholder="123 Main St, City, ST 12345"
              />
              {errorFor('address')}
            </div>
          </div>

          {/* Soft wash sold at the door (company switch; the component asks the server and shows nothing when it is off). Saved pins only. */}
          {pin?.id && isOnline && /^[0-9a-f-]{36}$/i.test(pin.id) ? (
            <div className="px-4 pb-4">
              <SoftWashSell
                leadId={pin.id}
                name={`${formData.first_name} ${formData.last_name}`.trim()}
                phone={formData.phone}
                email={formData.email}
                address={formData.address_text}
              />
            </div>
          ) : null}

          {/* Footer */}
          {(showScheduling || (pin && onDelete) || showDeleteConfirm) && (
          <div className="px-4 pt-4 pb-safe border-t bg-gray-50 space-y-3">
            {showScheduling && (
            <button
              type="submit"
              disabled={isSaving}
              className={`w-full py-4 rounded-xl font-semibold text-lg ${
                isSaving ? 'bg-gray-300 text-gray-900 cursor-not-allowed' : 'bg-green-600 text-white active:bg-green-700'
              }`}
            >
              {isSaving ? 'Saving...' : 'Schedule Inspection'}
            </button>
            )}
            
            {/* Delete button - only show for existing pins */}
            {pin && onDelete && !showDeleteConfirm && (
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(true)}
                className="w-full py-3 rounded-xl font-medium text-red-600 border border-red-200 bg-red-50 active:bg-red-100"
              >
                Delete Pin
              </button>
            )}
            
            {/* Delete confirmation */}
            {showDeleteConfirm && (
              <div className="bg-red-50 border border-red-200 rounded-xl p-4">
                <p className="text-sm text-red-800 mb-3">Are you sure you want to delete this pin? This cannot be undone.</p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setShowDeleteConfirm(false)}
                    className="flex-1 py-2 rounded-lg font-medium text-gray-700 bg-white border border-gray-300 active:bg-gray-100"
                    disabled={isDeleting}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleDelete}
                    disabled={isDeleting}
                    className="flex-1 py-2 rounded-lg font-medium text-white bg-red-600 active:bg-red-700 disabled:bg-gray-100 disabled:text-gray-600"
                  >
                    {isDeleting ? 'Deleting...' : 'Delete'}
                  </button>
                </div>
              </div>
            )}
          </div>
          )}
        </form>
      </div>

      <style jsx>{`
        @keyframes slide-up {
          from {
            transform: translateY(100%);
          }
          to {
            transform: translateY(0);
          }
        }
        .animate-slide-up {
          animation: slide-up 0.3s ease-out;
        }
      `}</style>
    </div>
  )
}
