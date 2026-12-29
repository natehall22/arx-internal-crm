'use client'

import { useEffect, useState } from 'react'
import { NotificationPoller, type PollState } from '@/lib/notification-poller'

interface AppointmentPrompt {
  id: string
  appointment_id: string
  prompt_at: string
  dismissed: boolean
  snooze_count: number
  scheduled_appointments: {
    id: string
    scheduled_for: string
    address_text: string | null
    lead_id: string | null
    opportunity_id?: string | null
    appointment_type?: string | null
    leads?: {
      id?: string
      homeowner_name: string | null
      address_text: string | null
    }
    setter?: {
      full_name: string | null
    }
  }
}

interface InspectionResult {
  id: string
  type: string
  title: string
  body: string
  created_at: string
  read_at: string | null
  data: {
    appointment_id?: string
    opportunity_id?: string
    lead_id?: string
    outcome: string
    closer_name?: string
    notes?: string
    setter_feedback?: string
  }
}

type State = PollState<AppointmentPrompt, InspectionResult>

const EMPTY: State = { notifications: [], listLoaded: false, listFailed: false, unreadCount: 0, appointmentPrompts: [], inspectionResults: [] }

let poller: NotificationPoller<AppointmentPrompt, InspectionResult> | null = null

function getPoller() {
  if (typeof window === 'undefined') return null
  poller ??= new NotificationPoller<AppointmentPrompt, InspectionResult>(document, window)
  return poller
}

/** Poll now: call after the person does something that changes the badge or a prompt. */
export function refreshNotifications() {
  getPoller()?.refresh()
}

/** A page change: poll unless one just ran. */
export function wakeNotifications() {
  getPoller()?.wake()
}

function loadList() {
  void getPoller()?.loadList()
}

/** After the person answers something inside the list: read the badge and the list again. */
export function reloadNotifications() {
  refreshNotifications()
  loadList()
}

export function useRealtimeUpdates() {
  const [state, setState] = useState<State>(EMPTY)

  useEffect(() => getPoller()?.subscribe(setState), [])

  return { ...state, refresh: refreshNotifications, loadList }
}

export function useNotifications() {
  const { notifications, listLoaded, listFailed, unreadCount, refresh, loadList: load } = useRealtimeUpdates()
  return { notifications, listLoaded, listFailed, unreadCount, refresh, loadList: load }
}

export function useAppointmentPrompts() {
  const { appointmentPrompts, refresh } = useRealtimeUpdates()
  return { prompts: appointmentPrompts, refresh }
}

export function useInspectionResults() {
  const { inspectionResults, refresh } = useRealtimeUpdates()
  return { results: inspectionResults, refresh }
}

/** Changes once a minute while the tab is visible (the one shared poll): screens that refresh themselves re-read on it. */
export function usePollBeat(): number | undefined {
  return useRealtimeUpdates().polledAt
}
