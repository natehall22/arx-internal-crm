'use client'

import { useEffect, useState, useCallback, useMemo, useRef } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { matchesCanvassDispositionFilter, matchesCanvassTimeFilter, parseCanvassTimeFilter, type CanvassTimeFilter } from '@/lib/canvass-pin-filter'
import { CanvassTerritoriesEditor } from '@/components/canvass-territories/CanvassTerritoriesEditor'
import CanvassMap, { type WeatherContext } from './components/CanvassMap'
import CanvassNav from './components/CanvassNav'
import LeadModal from './components/LeadModal'
import StormPeekSheet from './components/StormPeekSheet'
import SolarVerifySheet, { type SolarCandidatePeek } from './components/SolarVerifySheet'
import SyncStatus from './components/SyncStatus'
import MovedHostNotice from './components/MovedHostNotice'
import UnsentDoorsNotice from './components/UnsentDoorsNotice'
import QueuedEditsNotice from './components/QueuedEditsNotice'
import { lookupPinStorm } from './lib/weather-overlay'
import { recordSuccessfulInspectionSubmit } from './lib/inspectionSubmitCooldown'
import { LOCAL_PIN_PREFIX, useOfflineStore, waitingPins } from './lib/offlineStore'
import { useGeolocation, isUsableFix } from './lib/useGeolocation'
import { useViewportLeads, ViewportPin, FullPinData } from './lib/useViewportLeads'
import { offlineDoorOwner, writeDeviceOwner } from '@/lib/canvass-device'
import { DOOR_OWNER_MISMATCH, doorTagFields, sameDoorOwner, splitDoors, type DoorOwner } from '@/lib/canvass-door-owner'
import { PIN_GONE, type QueuedEdit } from '@/lib/canvass-queued-edit'
import type { AssignedTerritoryMapPayload } from '@/lib/canvass-territories'
import { isOrgSuperuserRoleSlug } from '@/lib/org-role-constants'
import { formatPhone } from '@/lib/format'
import { coord } from '@/lib/crew-flow'
import { useOrgFeatures } from '@/hooks/useOrgFeatures'
import { registerCanvassServiceWorker, hasWaitingUpdate, applyWaitingUpdate } from '@/lib/service-worker-scope'

// Global type declarations for Google Maps and MarkerClusterer
declare global {
  interface Window {
    google?: any
    markerClusterer?: any
  }
}

// Declare google as a global variable for TypeScript
declare const google: any

// Bounds type (google.maps.LatLngBounds at runtime)
type MapBounds = any

export type CanvassPin = {
  id: string
  /** Stable client UUID for offline-sync idempotency (set when pin is first queued). */
  client_lead_id?: string
  lat: number
  lng: number
  homeowner_name?: string
  address_text?: string
  phone?: string
  email?: string
  status: string
  disposition?: string
  notes?: string
  created_at: string
  updated_at?: string
  synced: boolean
  owner_user_id?: string
  owner_name?: string
  installation_agreement_signed_at?: string | null
  inspection_outcome_label?: string | null
  inspection_outcome_at?: string | null
  inspection_outcome_by?: string | null
  close_outcome_label?: string | null
  close_outcome_at?: string | null
  outcome_time_zone?: string | null
  rep_lat?:             number | null
  rep_lng?:             number | null
  rep_geo_accuracy?:    number | null
  rep_geo_captured_at?: string | null
  /** The person and company this door was knocked under, on doors waiting on the phone (lib/canvass-door-owner.ts). */
  queued_by?: DoorOwner | null
  /** Set when the server refused this queued knock with a 4xx a retry will not fix (lib/host-handoff.ts). */
  sync_error?: { status: number; message: string; at: string; code?: string } | null
  /** Set on a queue item that is a change to a saved pin, not a new door (lib/canvass-queued-edit.ts). */
  edit?: QueuedEdit
}

// Union type for display
type DisplayPin = CanvassPin | ViewportPin

function hasInstallationSale(pin: DisplayPin): boolean {
  if ('ia' in pin && pin.ia) return true
  return Boolean(
    'installation_agreement_signed_at' in pin &&
      pin.installation_agreement_signed_at
  )
}

function toViewportPin(pin: Pick<
  CanvassPin,
  'id' | 'lat' | 'lng' | 'disposition' | 'status' | 'owner_user_id' | 'created_at' | 'installation_agreement_signed_at'
>): ViewportPin {
  return {
    id: pin.id,
    lat: pin.lat,
    lng: pin.lng,
    d: pin.disposition || null,
    s: pin.status,
    o: pin.owner_user_id || null,
    t: pin.created_at,
    ia: Boolean(pin.installation_agreement_signed_at),
  }
}

export default function CanvassPage() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const workAreasParam = searchParams.get('areas') === '1'

  // `/canvass?at=<lat>,<lng>` (a Gopher suggestion's map link): open the map there.
  const atParam = searchParams.get('at')
  const mapFocus = useMemo(() => {
    const [lat, lng] = (atParam ?? '').split(',')
    return coord(lat, lng)
  }, [atParam])

  const [selectedPin, setSelectedPin] = useState<CanvassPin | null>(null)
  const [showLeadModal, setShowLeadModal] = useState(false)
  const [newPinLocation, setNewPinLocation] = useState<{ lat: number; lng: number } | null>(null)
  const [prefillAddress, setPrefillAddress] = useState<string>('')
  const [loading, setLoading] = useState(true)
  const [profile, setProfile] = useState<any>(null)
  /** The server answered "no" when asked who is signed in (not a lost signal). */
  const [serverRefused, setServerRefused] = useState(false)
  const [viewMode, setViewMode] = useState<'map' | 'list'>('map')
  
  // Users and teams for scheduling
  const [users, setUsers] = useState<Array<{ id: string; full_name: string; has_calendar?: boolean }>>([])
  const [teams, setTeams] = useState<Array<{ id: string; name: string }>>([])
  const [inspectionDuration, setInspectionDuration] = useState(60)
  const [companyTimeZone, setCompanyTimeZone] = useState<string | null>(null)
  const [assignedTerritories, setAssignedTerritories] = useState<AssignedTerritoryMapPayload[]>([])
  const [weatherContext, setWeatherContext] = useState<WeatherContext | null>(null)
  const [peekLocation, setPeekLocation] = useState<{ lat: number; lng: number } | null>(null)
  // A layer shows only when the global env switch is on AND the company's own switch is on (Settings → Features;
  // both need Door knocking, which lib/org-features.ts enforces). The routes refuse the same way.
  const orgFeatures = useOrgFeatures()
  const weatherOverlayEnabled = process.env.NEXT_PUBLIC_CANVASS_WEATHER_OVERLAY === 'true' && orgFeatures.canvassWeather
  const roofAgeEnabled = process.env.NEXT_PUBLIC_CANVASS_ROOF_AGE === 'true' && orgFeatures.canvassRoofAge
  const solarEnabled = process.env.NEXT_PUBLIC_CANVASS_SOLAR === 'true' && orgFeatures.canvassSolar
  const [solarPeek, setSolarPeek] = useState<SolarCandidatePeek | null>(null)
  const [answeredSolarCandidateId, setAnsweredSolarCandidateId] = useState<string | null>(null)

  const peekSummary = useMemo(() => {
    if (!peekLocation) return null
    if (!weatherContext) {
      return {
        kind: 'none' as const,
        headline: '',
        expandedHeadline: '',
        talkTrack:
          'This neighborhood may have been impacted by recent storms — we’re offering free roof inspections in the area.',
        emptyMessage:
          'Storm data is unavailable right now. Nearby homes may still have damage.',
      }
    }
    return lookupPinStorm(
      weatherContext.layer,
      weatherContext.features,
      peekLocation.lat,
      peekLocation.lng,
    )
  }, [weatherContext, peekLocation])
  
  // Disposition settings from admin
  const [dispositions, setDispositions] = useState<Array<{ id: string; label: string; color: string; active: boolean }>>([
    { id: 'not_home', label: 'Not Home', color: '#9CA3AF', active: true },
    { id: 'bad_roof', label: 'Bad Roof', color: '#78716C', active: true },
    { id: 'renter', label: 'Renter', color: '#A1A1AA', active: true },
    { id: 'go_back', label: 'Go Back', color: '#F59E0B', active: true },
    { id: 'hot_lead', label: 'Hot Lead', color: '#EF4444', active: true },
    { id: 'not_interested', label: 'Not Interested', color: '#6B7280', active: true },
  ])
  
  const { position, error: geoError, requestPermission } = useGeolocation()
  const [updateReady, setUpdateReady] = useState(false)
  const swRegistrationRef = useRef<ServiceWorkerRegistration | null>(null)
  const [fixNotice, setFixNotice] = useState<string | null>(null)
  const { pendingLeads, sentIds, keptNewer, addLead, addEdit, removeLead, dismissKeptNewer, syncLeads, isOnline, isSyncing, viewer, viewerConfirmed, signedInAsOther, setViewer, noteSignedInAsOther, claimUnclaimed } = useOfflineStore()
  // Doors waiting on this phone: only the signed-in person's own are shown and sent (the store sends the same split).
  const waiting = useMemo(() => splitDoors(pendingLeads, viewer), [pendingLeads, viewer])
  const waitingOnMap = useMemo(() => waitingPins(waiting.mine), [waiting.mine])
  const refusedEdits = useMemo(
    () => waiting.mine.filter((l) => l.edit && l.sync_error).map((l) => ({ id: l.id, where: l.address_text?.split(',')[0]?.trim() || 'A pin', reason: l.sync_error?.message ?? '' })),
    [waiting.mine]
  )
  const myKeptNewer = useMemo(() => (viewer ? keptNewer.filter((k) => sameDoorOwner(k.by, viewer)) : []), [keptNewer, viewer])
  
  const { 
    pins: viewportPins, 
    loading: viewportLoading, 
    totalLoaded: viewportTotalLoaded,
    fetchForBounds,
    getPinDetails,
    clearCache: clearViewportCache,
    addPin: addViewportPin,
    updatePin: updateViewportPin,
    removePin: removeViewportPin,
    refreshPins,
    dispositionFilter,
    setDispositionFilter,
  } = useViewportLeads()
  
  // State for loading pin details (viewport mode)
  const [loadingPinDetails, setLoadingPinDetails] = useState(false)
  const [refetchTrigger, setRefetchTrigger] = useState(0)

  // Strip legacy mapDataMode from localStorage (viewport-only map)
  useEffect(() => {
    try {
      const raw = localStorage.getItem('canvass-settings')
      if (!raw) return
      const parsed = JSON.parse(raw) as Record<string, unknown>
      if ('mapDataMode' in parsed) {
        delete parsed.mapDataMode
        localStorage.setItem('canvass-settings', JSON.stringify(parsed))
      }
    } catch {
      // ignore
    }
  }, [])

  useEffect(() => {
    loadData()

    // Ask the browser not to evict the offline queue under storage pressure. Best effort, silent.
    navigator.storage?.persist?.()?.catch(() => {})

    // One worker, scope /canvass (lib/service-worker-scope.ts): retires the old `/` registration first.
    let registration: ServiceWorkerRegistration | null = null
    const check = async () => {
      if (document.visibilityState !== 'visible') return
      let newer = hasWaitingUpdate(registration)
      try {
        await registration?.update()
        newer = hasWaitingUpdate(registration)
        const res = await fetch('/api/build-id', { cache: 'no-store' })
        if (res.ok) {
          const { id } = (await res.json()) as { id?: string }
          if (id && id !== 'dev' && process.env.NEXT_PUBLIC_BUILD_ID && id !== process.env.NEXT_PUBLIC_BUILD_ID) newer = true
        }
      } catch {
        // offline: keep what we know
      }
      if (newer) setUpdateReady(true)
    }
    registerCanvassServiceWorker()
      .then((reg) => {
        registration = reg
        swRegistrationRef.current = reg
        reg?.addEventListener('updatefound', () => reg.installing?.addEventListener('statechange', () => void check()))
        void check()
      })
      .catch(console.error)
    document.addEventListener('visibilitychange', check)
    return () => document.removeEventListener('visibilitychange', check)
  }, [])

  /** Work areas deep-link only for managers; strip ?areas=1 for everyone else. */
  useEffect(() => {
    if (loading || !profile) return
    if (workAreasParam && !profile.canManageCanvassTerritories) {
      router.replace('/canvass')
    }
  }, [loading, profile, workAreasParam, router])

  // Send this person's waiting doors: at once when there is a new one to send, else every 20 s while any is left.
  const lastTriedCount = useRef(-1)
  useEffect(() => {
    if (!isOnline || !viewerConfirmed || waiting.mine.length === 0) {
      lastTriedCount.current = -1
      return
    }
    if (isSyncing) return
    if (lastTriedCount.current !== waiting.mine.length) {
      lastTriedCount.current = waiting.mine.length
      void syncLeads()
    }
    const t = window.setInterval(() => void syncLeads(), 20_000)
    return () => window.clearInterval(t)
  }, [isOnline, viewerConfirmed, waiting.mine.length, isSyncing, syncLeads])

  // Opened with no signal: ask who is signed in as soon as there is some (nothing is sent before). Never while a door is being typed:
  // a signed-out answer goes to the sign-in page.
  useEffect(() => {
    if (loading || viewerConfirmed || signedInAsOther || !isOnline || showLeadModal) return
    if (serverRefused) return // it answered and said no (e.g. a support session): asking again won't change it
    void loadData()
    const t = window.setInterval(() => void loadData(), 20_000)
    return () => window.clearInterval(t)
  }, [loading, viewerConfirmed, signedInAsOther, isOnline, showLeadModal, serverRefused])

  // A pin that has stopped waiting (sent, or its change removed) shows what the server has now: someone else may have changed it too.
  const waitedBefore = useRef<Set<string>>(new Set())
  useEffect(() => {
    const now = new Set(waitingOnMap.map((p) => p.id))
    const done = Array.from(waitedBefore.current).filter((id) => !now.has(id))
    waitedBefore.current = now
    // Someone else's name is on the page now: those pins were not sent, they are only out of sight.
    if (done.length === 0 || !viewerConfirmed) return
    for (const id of done) if (sentIds[id]) removeViewportPin(id)
    void refreshPins(done.map((id) => sentIds[id] ?? id).filter((id) => !id.startsWith(LOCAL_PIN_PREFIX)))
  }, [waitingOnMap, sentIds, viewerConfirmed, refreshPins, removeViewportPin])

  /** The server can't be reached: doors are filed under the person this page was made for, and wait. */
  const assumeViewer = () => {
    if (!useOfflineStore.getState().viewer) setViewer(offlineDoorOwner(), false)
  }

  const loadData = async () => {
    try {
      // Use API call instead of client-side Supabase (cookie compatibility)
      const response = await fetch('/api/canvass/data')
      
      if (!response.ok) {
        if (response.status === 401) {
          const next =
            typeof window !== 'undefined'
              ? `${window.location.pathname}${window.location.search}`
              : '/canvass'
          window.location.href = `/login?next=${encodeURIComponent(next)}`
          return
        }
        console.error('Failed to load canvass data:', response.status)
        if (response.status >= 500) assumeViewer()
        else {
          setServerRefused(true)
          setViewer(null, false)
        }
        setLoading(false)
        return
      }

      const data = await response.json()
      
      // Set profile from API response
      setProfile({
        id: data.currentUserId,
        full_name: data.currentUserName,
        email: data.currentUserEmail,
        org_name: data.orgName,
        role: data.currentUserRole,
        org_id: data.orgId,
        canManageCanvassTerritories: !!data.canManageCanvassTerritories,
      })
      
      if (data.currentUserId && data.orgId) {
        const owner = { userId: data.currentUserId, orgId: data.orgId }
        writeDeviceOwner(owner)
        setViewer(owner, true)
      }
      
      // Store users and teams for scheduling
      if (data.users) {
        setUsers(data.users.map((u: any) => ({
          id: u.id,
          full_name: u.full_name,
          has_calendar: u.has_calendar,
        })))
      }
      if (data.teams) {
        setTeams(data.teams.map((t: any) => ({
          id: t.id,
          name: t.name,
        })))
      }
      if (data.orgTimeZone) setCompanyTimeZone(data.orgTimeZone)
      if (data.inspectionDuration) {
        setInspectionDuration(data.inspectionDuration)
      }
      
      // Load dispositions from org settings
      if (data.orgSettings?.canvass_dispositions) {
        const orgDispositions = data.orgSettings.canvass_dispositions
        if (Array.isArray(orgDispositions) && orgDispositions.length > 0) {
          setDispositions(orgDispositions.filter((d: any) => d.active !== false))
        }
      }

      if (Array.isArray(data.assignedTerritories)) {
        setAssignedTerritories(data.assignedTerritories)
      } else {
        setAssignedTerritories([])
      }

      // Pins load via viewport bounds (useViewportLeads); pending offline leads merge in displayPins
      setLoading(false)
    } catch (error) {
      console.error('Error in loadData:', error)
      assumeViewer()
      setLoading(false)
    }
  }

  const handleBoundsChanged = useCallback((bounds: MapBounds, zoom: number) => {
    fetchForBounds(bounds, zoom)
  }, [fetchForBounds])

  const handleMapClick = useCallback((lat: number, lng: number) => {
    setNewPinLocation({ lat, lng })
    setSelectedPin(null)
    setPrefillAddress('')
    setShowLeadModal(true)
  }, [])

  const handleAddressSelect = useCallback((lat: number, lng: number, address: string) => {
    setNewPinLocation({ lat, lng })
    setSelectedPin(null)
    setPrefillAddress(address)
    setShowLeadModal(true)
  }, [])

  // Time filter (7d / 30d / 90d / All time), same options as the iPhone app. A standing preference: remembered on this device.
  const [timeFilter, setTimeFilter] = useState<CanvassTimeFilter>('all')
  useEffect(() => {
    try { setTimeFilter(parseCanvassTimeFilter(localStorage.getItem('canvass:pin-time-filter'))) } catch { /* storage blocked */ }
  }, [])
  const changeTimeFilter = useCallback((next: CanvassTimeFilter) => {
    setTimeFilter(next)
    try { localStorage.setItem('canvass:pin-time-filter', next) } catch { /* storage blocked */ }
  }, [])

  const displayPins: DisplayPin[] = useMemo(() => {
    const waitingIds = new Set(waitingOnMap.map((w) => w.id))
    const merged: DisplayPin[] = [
      ...waitingOnMap,
      ...viewportPins.filter((p) => !waitingIds.has(p.id)),
    ]
    const byDisposition =
      dispositionFilter == null || dispositionFilter === ''
        ? merged
        : merged.filter((p) => matchesCanvassDispositionFilter(p, dispositionFilter))
    if (timeFilter === 'all') return byDisposition
    const now = Date.now()
    // Unsynced (offline) pins are the rep's own fresh knocks: a time filter never hides them.
    return byDisposition.filter((p) => ('synced' in p && p.synced === false) || matchesCanvassTimeFilter(p as { t?: string; created_at?: string }, timeFilter, now))
  }, [waitingOnMap, viewportPins, dispositionFilter, timeFilter])

  const handlePinClick = useCallback(async (tapped: DisplayPin) => {
    setPeekLocation(null)
    setNewPinLocation(null)
    // A pin with something waiting opens as this phone has it, with the waiting change on it.
    const pin = waitingOnMap.find((w) => w.id === tapped.id) ?? tapped
    
    // If it's a viewport pin (minimal data), fetch full details
    if ('d' in pin && !('homeowner_name' in pin)) {
      setLoadingPinDetails(true)
      const details = await getPinDetails(pin.id)
      setLoadingPinDetails(false)
      
      if (details) {
        // Convert to CanvassPin format
        // Note: API returns canvass_notes, we map it to notes for the modal
        const fullPin: CanvassPin = {
          id: details.id,
          lat: details.lat,
          lng: details.lng,
          homeowner_name: details.homeowner_name,
          address_text: details.address_text,
          phone: details.phone,
          email: details.email,
          status: details.status,
          disposition: details.canvass_disposition,
          notes: details.canvass_notes || details.notes || '',
          created_at: details.created_at,
          updated_at: details.updated_at,
          synced: true,
          owner_user_id: details.owner_user_id,
          owner_name: details.owner?.full_name,
          installation_agreement_signed_at: details.installation_agreement_signed_at,
          inspection_outcome_label: details.inspection_outcome_label,
          inspection_outcome_at: details.inspection_outcome_at,
          inspection_outcome_by: details.inspection_outcome_by,
          close_outcome_label: details.close_outcome_label,
          close_outcome_at: details.close_outcome_at,
          outcome_time_zone: details.outcome_time_zone,
        }
        setSelectedPin(fullPin)
        setShowLeadModal(true)
      } else if (!useOfflineStore.getState().isOnline) {
        setFixNotice('No signal. This pin opens when you are connected.')
        window.setTimeout(() => setFixNotice(null), 4000)
      }
    } else {
      // It's already a full CanvassPin
      setSelectedPin(pin as CanvassPin)
      setShowLeadModal(true)
    }
  }, [getPinDetails, waitingOnMap])

  // `/canvass?lead=<id>` (a pin follow-up task's link): open that pin once the map is ready. The details route applies the
  // person's own pin rules; a pin they can't see simply doesn't open.
  const leadParam = searchParams.get('lead')
  const openedLeadParam = useRef<string | null>(null)
  useEffect(() => {
    if (loading || !leadParam || !/^[0-9a-f-]{36}$/i.test(leadParam) || openedLeadParam.current === leadParam) return
    openedLeadParam.current = leadParam
    void handlePinClick({ id: leadParam, d: '' } as unknown as DisplayPin)
  }, [loading, leadParam, handlePinClick])

  const handleSaveLead = async (leadData: Partial<CanvassPin> & {
    schedule_inspection?: boolean
    closer_user_id?: string
    inspection_scheduled_for?: string
  }) => {
    // When this knock actually happened, independent of geolocation permission (unlike
    // rep_geo_captured_at below, which is null when location access was denied — the
    // canvass app is offline-first, so this is what lets the server tell "knocked Friday,
    // synced Monday" apart from "knocked Monday," instead of stamping every knock with
    // whenever the sync request happens to reach the server. See log_canvass_knock() in
    // 202608250001_canvass_knocks.sql.
    const knockedAt = new Date().toISOString()

    // Snapshot rep position at the exact moment of knock — may be null if permission not granted
    const repGeoSnapshot = position
      ? {
          rep_lat:             position.lat,
          rep_lng:             position.lng,
          rep_geo_accuracy:    position.accuracy,
          rep_geo_captured_at: new Date(position.timestamp).toISOString(),
        }
      : { rep_lat: null, rep_lng: null, rep_geo_accuracy: null, rep_geo_captured_at: null }

    /** Nothing was kept: say so and leave the sheet open with what was typed. */
    const phoneFull = () => {
      alert('Not saved. This phone is out of storage space. Keep this open and tap Save again when you have signal, or free up some space first.')
      return true
    }

    if (selectedPin) {
      // Update existing pin via API
      let apiSuccess = false
      const wantsSchedule = Boolean(leadData.schedule_inspection)

      // Inspection scheduling must persist via API — never treat flaky "offline" or unsynced pins as success.
      if (wantsSchedule) {
        if (!isOnline) {
          alert(
            'Not booked. Booking an appointment needs a connection. Connect and try again, or save the pin without booking.'
          )
          return
        }
        if (!selectedPin.synced) {
          alert(
            'Not booked. This pin still has something waiting to send. Wait a moment, then open it again and book.'
          )
          return
        }
      }

      /** No signal, or an earlier change to this pin is still waiting: this one waits behind it (canvass/lib/offlineStore.ts). */
      const keepOnPhone = () => {
        if (!addEdit(selectedPin, leadData, knockedAt, repGeoSnapshot)) {
          phoneFull()
          return
        }
        apiSuccess = true
        if (isOnline) void syncLeads()
      }

      if (wantsSchedule || (isOnline && selectedPin.synced)) {
        try {
          const response = await fetch('/api/canvass/lead', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              lead_id: selectedPin.id,
              ...doorTagFields(viewer),
              homeowner_name: leadData.homeowner_name,
              phone: leadData.phone,
              email: leadData.email,
              address_text: leadData.address_text,
              canvass_notes: leadData.notes,
              canvass_disposition: leadData.disposition,
              knocked_at: knockedAt,
              // Scheduling fields
              schedule_inspection: leadData.schedule_inspection,
              closer_user_id: leadData.closer_user_id,
              inspection_scheduled_for: leadData.inspection_scheduled_for,
              ...repGeoSnapshot,
            }),
          })
          
          if (response.ok) {
            apiSuccess = true
            const data = await response.json()
            if (leadData.schedule_inspection) {
              recordSuccessfulInspectionSubmit()
            }
            console.log('Lead updated successfully:', { 
              lead_id: data.lead_id,
              disposition: leadData.disposition,
              notes: leadData.notes 
            })
            if (data.calendar_synced) {
              console.log('Calendar synced successfully')
            }
            if (data.opportunity_id) {
              console.log('Opportunity created:', data.opportunity_id)
            }
          } else {
            const errorData = await response.json().catch(() => ({}))
            console.error('Failed to update lead - API error:', errorData)
            const someoneElse = (errorData as { code?: string }).code === DOOR_OWNER_MISMATCH
            if (someoneElse) noteSignedInAsOther()
            if (someoneElse && !wantsSchedule) {
              // Another login took over this browser: the change is this page's person's, so it waits here for them.
              keepOnPhone()
            } else {
              const msg =
                typeof (errorData as { error?: string }).error === 'string'
                  ? (errorData as { error: string }).error
                  : 'Failed to save changes. Please try again.'
              alert(msg)
            }
          }
        } catch (error) {
          console.error('Failed to update lead:', error)
          if (wantsSchedule) {
            alert('Could not reach the server, so your appointment was not booked. Try again when you have signal.')
          } else {
            keepOnPhone()
          }
        }
      } else {
        // Never a booking (guarded above).
        keepOnPhone()
      }
      
      // Only update local state if API succeeded (or offline)
      if (!apiSuccess) {
        return
      }
      
      // Update local state
      const updatedPin = { ...selectedPin, ...leadData, ...repGeoSnapshot }
      if (leadData.schedule_inspection) {
        updatedPin.status = 'inspection'
        updatedPin.disposition = 'scheduled'
      }

      updateViewportPin(toViewportPin(updatedPin))
    } else if (newPinLocation) {
      let createFailed = false

      if (leadData.schedule_inspection && !isOnline) {
        alert(
          'Not booked. Booking an appointment needs a connection. Save the pin without booking, then book when you are connected.'
        )
        return
      }

      // Create new pin
      const newPin: CanvassPin = {
        id: `${LOCAL_PIN_PREFIX}${Date.now()}`,
        client_lead_id: crypto.randomUUID(),
        lat: newPinLocation.lat,
        lng: newPinLocation.lng,
        homeowner_name: leadData.homeowner_name,
        address_text: leadData.address_text,
        phone: leadData.phone,
        email: leadData.email,
        status: leadData.schedule_inspection ? 'inspection' : 'new',
        disposition: leadData.schedule_inspection ? 'scheduled' : leadData.disposition,
        notes: leadData.notes,
        created_at: knockedAt,
        synced: false,
        owner_user_id: profile?.id,
        ...repGeoSnapshot,
      }

      if (isOnline) {
        // Save directly to server via API
        try {
          const response = await fetch('/api/canvass/lead', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              lat: newPinLocation.lat,
              lng: newPinLocation.lng,
              homeowner_name: leadData.homeowner_name,
              address_text: leadData.address_text,
              phone: leadData.phone,
              email: leadData.email,
              canvass_disposition: leadData.disposition,
              canvass_notes: leadData.notes,
              source: 'canvass',
              client_lead_id: newPin.client_lead_id,
              ...doorTagFields(viewer),
              knocked_at: knockedAt,
              // Scheduling fields
              schedule_inspection: leadData.schedule_inspection,
              closer_user_id: leadData.closer_user_id,
              inspection_scheduled_for: leadData.inspection_scheduled_for,
              ...repGeoSnapshot,
            }),
          })

          if (response.ok) {
            const data = await response.json()
            if (leadData.schedule_inspection) {
              recordSuccessfulInspectionSubmit()
            }
            if (data.lead_id) {
              newPin.id = data.lead_id
              newPin.synced = true
            }
            // Match server + existing-pin path: API may omit schedule_inspection; opportunity can be null
            if (
              leadData.schedule_inspection ||
              data.schedule_inspection ||
              data.opportunity_id
            ) {
              newPin.status = 'inspection'
              newPin.disposition = 'scheduled'
            }
            if (data.calendar_synced) {
              console.log('Calendar synced successfully')
            }
          } else {
            const errorData = await response.json().catch(() => ({}))
            const someoneElse = (errorData as { code?: string }).code === DOOR_OWNER_MISMATCH
            if (someoneElse) noteSignedInAsOther()
            if (someoneElse && !leadData.schedule_inspection) {
              // Another login took over this browser: the door is this page's person's, so it waits here for them.
              if (!addLead(newPin)) createFailed = phoneFull()
            } else {
              const msg =
                typeof (errorData as { error?: string }).error === 'string'
                  ? (errorData as { error: string }).error
                  : 'Could not save lead. Please try again.'
              const rrDetail = (errorData as { round_robin_detail?: string }).round_robin_detail
              if (rrDetail) console.error('Canvass schedule detail:', rrDetail)
              alert(msg)
              createFailed = true
            }
          }
        } catch (error) {
          console.error('Failed to create lead:', error)
          if (leadData.schedule_inspection) {
            alert(
              'Could not schedule the inspection (network error). Your appointment was not booked — please try again.'
            )
            createFailed = true
          } else {
            // Network error — queue basic lead for sync (no schedule payload in offline queue)
            if (!addLead(newPin)) createFailed = phoneFull()
          }
        }
      } else {
        // Offline: non-scheduled pins only (scheduling blocked above)
        if (!addLead(newPin)) createFailed = phoneFull()
      }

      if (createFailed) {
        return
      }

      addViewportPin(toViewportPin(newPin))
    }

    setShowLeadModal(false)
    setSelectedPin(null)
    setNewPinLocation(null)
    setPrefillAddress('')
    setRefetchTrigger(t => t + 1)
  }

  const handleDropPinAtLocation = () => {
    if (position && !isUsableFix(position)) {
      // Too old or too rough: never drop on it. Restart the watch for a fresh fix; the button works once it lands.
      setFixNotice('Getting your exact location…')
      window.setTimeout(() => setFixNotice(null), 4000)
      requestPermission()
    } else if (position) {
      handleMapClick(position.lat, position.lng)
    } else {
      if (geoError) alert(geoError)
      requestPermission()
    }
  }

  const showWorkAreasPanel =
    workAreasParam && profile?.canManageCanvassTerritories === true

  const clearWorkAreasQuery = useCallback(() => {
    router.replace('/canvass')
  }, [router])

  const handleViewModeChange = useCallback(
    (mode: 'map' | 'list') => {
      clearWorkAreasQuery()
      setViewMode(mode)
    },
    [clearWorkAreasQuery]
  )

  const openWorkAreas = useCallback(() => {
    router.replace('/canvass?areas=1')
  }, [router])

  const handleDeleteLead = async (pinId: string) => {
    if (!isOnline) {
      alert('Cannot delete pins while offline')
      return
    }

    try {
      const response = await fetch(`/api/canvass/lead?id=${pinId}`, {
        method: 'DELETE',
      })

      if (response.ok || response.status === 404) {
        removeViewportPin(pinId)
        
        setShowLeadModal(false)
        setSelectedPin(null)
        setRefetchTrigger(t => t + 1)
      } else {
        const data = await response.json()
        alert(data.error || 'Failed to delete pin')
      }
    } catch (error) {
      console.error('Failed to delete lead:', error)
      alert('Failed to delete pin')
    }
  }

  if (loading) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-gray-100">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-indigo-600 border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
          <p className="text-gray-600">Loading...</p>
        </div>
      </div>
    )
  }

  return (
    <div className="h-dvh flex flex-col bg-gray-100">
      {updateReady && (
        <button
          type="button"
          onClick={() => applyWaitingUpdate(swRegistrationRef.current)}
          className="w-full min-h-[44px] bg-amber-100 text-[#2c2c2a] text-sm font-semibold px-4 py-2 text-center"
        >
          New version — tap to refresh
        </button>
      )}
      {fixNotice && (
        <div role="status" className="w-full bg-white text-[#2c2c2a] text-sm font-semibold px-4 py-2 text-center">
          {fixNotice}
        </div>
      )}
      {/* Header */}
      <header className="bg-indigo-600 text-white px-4 py-3 flex items-center justify-between safe-area-top">
        <div className="flex items-center gap-3">
          <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
          </svg>
          <div>
            <h1 className="font-bold text-lg leading-tight">Canvass</h1>
            <p className="text-xs text-indigo-200">
              {showWorkAreasPanel ? 'Work areas — draw polygons & assign reps' : profile?.full_name}
            </p>
          </div>
        </div>
        <SyncStatus pendingCount={waiting.mine.length} isOnline={isOnline} isSyncing={isSyncing} />
      </header>

      {/* Only on an old app address: sends what is saved on this phone, then links to the new address. */}
      <MovedHostNotice />

      <UnsentDoorsNotice
        others={viewer ? waiting.others.length : 0}
        unclaimed={viewerConfirmed ? waiting.unclaimed : []}
        login={{ name: profile?.full_name ?? null, email: profile?.email ?? null, company: profile?.org_name ?? null }}
        signedInAsOther={signedInAsOther}
        onClaim={claimUnclaimed}
      />

      <QueuedEditsNotice
        refused={refusedEdits}
        kept={myKeptNewer}
        onRemove={(id) => {
          const item = pendingLeads.find((l) => l.id === id)
          removeLead(id)
          if (item?.edit && item.sync_error?.code === PIN_GONE) removeViewportPin(item.edit.of)
        }}
        onDismiss={dismissKeptNewer}
      />

      {/* Main Content */}
      <main className="flex-1 relative overflow-hidden">
        {showWorkAreasPanel ? (
          <div className="h-full overflow-y-auto overflow-x-hidden p-3 pb-28 sm:p-4">
            <CanvassTerritoriesEditor forbiddenRedirect="/canvass" compact />
          </div>
        ) : viewMode === 'map' ? (
          <CanvassMap
            pins={displayPins}
            currentPosition={position}
            focus={mapFocus}
            onMapClick={handleMapClick}
            onStormPeek={(lat, lng) => setPeekLocation({ lat, lng })}
            onPinClick={handlePinClick}
            onAddressSelect={handleAddressSelect}
            onBoundsChanged={handleBoundsChanged}
            isViewportMode
            viewportLoading={viewportLoading || loadingPinDetails}
            totalPinsLoaded={viewportTotalLoaded}
            onRefreshArea={clearViewportCache}
            refetchTrigger={refetchTrigger}
            dispositionFilter={dispositionFilter}
            onDispositionFilterChange={setDispositionFilter}
            timeFilter={timeFilter}
            onTimeFilterChange={changeTimeFilter}
            dispositions={dispositions}
            assignedTerritories={assignedTerritories}
            weatherOverlayEnabled={weatherOverlayEnabled}
            onWeatherContextChange={setWeatherContext}
            roofAgeEnabled={roofAgeEnabled}
            solarEnabled={solarEnabled}
            onSolarVerify={(candidate) => setSolarPeek(candidate)}
            answeredSolarCandidateId={answeredSolarCandidateId}
          />
        ) : (
          <div className="h-full overflow-y-auto p-4 pb-24">
            <div className="space-y-3">
              {displayPins.length === 0 ? (
                <div className="text-center py-12 text-gray-700">
                  <svg className="w-16 h-16 mx-auto mb-4 text-gray-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" />
                  </svg>
                  <p>No pins dropped today</p>
                  <p className="text-sm">Tap the map to drop your first pin</p>
                </div>
              ) : (
                displayPins.map(pin => {
                  // Handle both CanvassPin and ViewportPin formats
                  const isViewportPin = 'd' in pin
                  const disposition = isViewportPin ? (pin as ViewportPin).d : (pin as CanvassPin).disposition
                  const homeownerName = isViewportPin ? null : (pin as CanvassPin).homeowner_name
                  const addressText = isViewportPin ? null : (pin as CanvassPin).address_text
                  const phone = isViewportPin ? null : (pin as CanvassPin).phone
                  const synced = isViewportPin ? true : (pin as CanvassPin).synced
                  const sold = hasInstallationSale(pin)
                  
                  return (
                    <button
                      key={pin.id}
                      onClick={() => handlePinClick(pin)}
                      className="w-full bg-white rounded-xl p-4 shadow-sm border text-left"
                    >
                      <div className="flex items-start justify-between">
                        <div className="flex-1">
                          <div className="flex items-center gap-2">
                            <h3 className="font-medium text-gray-900">
                              {homeownerName || 'Tap to view'}
                            </h3>
                            {sold && (
                              <span className="px-1.5 py-0.5 bg-green-100 text-green-700 text-xs rounded">
                                Sold
                              </span>
                            )}
                            {!synced && (
                              <span className="px-1.5 py-0.5 bg-yellow-100 text-yellow-700 text-xs rounded">
                                Waiting to send
                              </span>
                            )}
                          </div>
                          <p className="text-sm text-gray-700 mt-0.5">
                            {addressText || `${pin.lat.toFixed(4)}, ${pin.lng.toFixed(4)}`}
                          </p>
                          {phone && (
                            <p className="text-sm text-gray-700">{formatPhone(phone)}</p>
                          )}
                        </div>
                        <span className={`px-2 py-1 text-xs rounded-full font-medium ${
                          disposition === 'hot_lead' ? 'bg-red-100 text-red-700' :
                          disposition === 'go_back' ? 'bg-yellow-100 text-yellow-700' :
                          disposition === 'not_home' ? 'bg-gray-100 text-gray-600' :
                          disposition === 'not_interested' ? 'bg-gray-100 text-gray-600' :
                          'bg-blue-100 text-blue-700'
                        }`}>
                          {disposition?.replace('_', ' ') || 'New'}
                        </span>
                      </div>
                    </button>
                  )
                })
              )}
            </div>
          </div>
        )}

        {!showWorkAreasPanel && (
          <button
            type="button"
            onClick={handleDropPinAtLocation}
            className="absolute bottom-24 right-4 z-10 flex h-14 w-14 items-center justify-center rounded-full bg-indigo-600 text-white shadow-lg transition-transform active:scale-95"
          >
            <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6m0 0v6m0-6h6m-6 0H6" />
            </svg>
          </button>
        )}
      </main>

      {/* Bottom Navigation */}
      <CanvassNav
        viewMode={viewMode}
        onViewModeChange={handleViewModeChange}
        showWorkAreasLink={profile?.canManageCanvassTerritories === true}
        workAreasActive={showWorkAreasPanel}
        onWorkAreas={profile?.canManageCanvassTerritories ? openWorkAreas : undefined}
        todayCount={displayPins.filter(p => {
          const today = new Date()
          today.setHours(0, 0, 0, 0)
          const createdAt = 't' in p ? p.t : (p as CanvassPin).created_at
          return new Date(createdAt) >= today
        }).length}
      />

      {/* Storm peek (overlay on — tap map/dot without creating a pin) */}
      {peekLocation && peekSummary && (
        <StormPeekSheet
          summary={peekSummary}
          onDropPin={() => {
            handleMapClick(peekLocation.lat, peekLocation.lng)
            setPeekLocation(null)
          }}
          onClose={() => setPeekLocation(null)}
        />
      )}

      {/* Solar candidate verification (tap a purple ring) */}
      {solarPeek && (
        <SolarVerifySheet
          candidate={solarPeek}
          onAnswered={(candidateId) => setAnsweredSolarCandidateId(candidateId)}
          onClose={() => setSolarPeek(null)}
        />
      )}

      {/* Lead Modal */}
      {showLeadModal && (
        <LeadModal
          pin={selectedPin}
          location={newPinLocation}
          prefillAddress={prefillAddress}
          onSave={handleSaveLead}
          onDelete={
            // Sold/customer pins are admin-delete only (server enforces this too)
            selectedPin?.synced &&
            (isOrgSuperuserRoleSlug(profile?.role) || !hasInstallationSale(selectedPin))
              ? handleDeleteLead
              : undefined
          }
          onClose={() => {
            setShowLeadModal(false)
            setSelectedPin(null)
            setNewPinLocation(null)
            setPrefillAddress('')
            setRefetchTrigger(t => t + 1)
          }}
          users={users}
          teams={teams}
          inspectionDuration={inspectionDuration}
          isOnline={isOnline}
          dispositions={dispositions}
          weatherContext={weatherContext}
          currentUserId={profile?.id ?? null}
          orgId={profile?.org_id ?? null}
          companyTimeZone={companyTimeZone}
        />
      )}
    </div>
  )
}
