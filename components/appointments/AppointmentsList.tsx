'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { MoreHorizontal, Phone } from 'lucide-react'
import type { ColumnDef } from '@tanstack/react-table'
import { formatInTimeZone } from 'date-fns-tz'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DataTable, type TableApi, type TableFilter, type TableView } from '@/components/ui/data-table'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { Select } from '@/components/ui/field'
import { toast } from '@/components/ui/toast'
import { LoadFailed } from '@/components/ui/empty-state'
import { MoreMenu, type MoreMenuItem } from '@/components/ui/more-menu'
import { StatTiles, type StatTile } from '@/components/ui/stat-tiles'
import { feedbackHref } from '@/lib/appointment-outcome'
import { ACTION_COLORS } from '@/lib/action-colors'
import { APPT_LIST_CAP, NO_FEEDBACK_TYPES, appointmentTiles, computeApptStats, dayHeading, inSoFar, inWeek, outcomeOf, type ApptStats } from '@/lib/appointment-tiles'
import { appointmentsWord } from '@/lib/industry-profiles'
import { CALENDAR_BUSINESS_TZ } from '@/lib/calendar-business-tz'
import { telHref } from '@/lib/format'
import { stripCountry } from '@/lib/places-address'
import type { TickerWindows } from '@/lib/ticker-windows'

interface Appointment {
  id: string
  lead_id?: string | null
  opportunity_id?: string | null
  scheduled_for: string
  duration_minutes: number
  address_text: string | null
  notes: string | null
  status: string
  appointment_type?: string | null
  closer_user_id: string
  canvasser_user_id: string | null
  leads?: { homeowner_name: string | null; phone: string | null }
  closer?: { id: string; full_name: string | null }
  setter?: { id: string; full_name: string | null }
  feedback?: { outcome: string; notes: string | null; setter_feedback: string | null; completed_at: string } | null
}
interface User { id: string; full_name: string | null; role: string }

const OUTCOME_LABEL: Record<string, string> = { sale: 'Moving forward', not_home: 'No show', said_no: 'Said no', rescheduled: 'Rescheduled' }

/** upcoming | needs_feedback | past — one value per row, the basis of the built-in views. Insurance calls and adjuster meetings never take the inspection feedback form (lib/appointment-tiles.ts). */
function stageOf(a: Appointment, now = Date.now()): 'upcoming' | 'needs_feedback' | 'past' {
  const past = new Date(a.scheduled_for).getTime() < now
  if (a.status === 'scheduled') return past ? (NO_FEEDBACK_TYPES.has(String(a.appointment_type)) ? 'past' : 'needs_feedback') : 'upcoming'
  return 'past'
}

/** 'no_show' → 'No show'. */
const sentence = (v: string) => v.charAt(0).toUpperCase() + v.slice(1).replace(/_/g, ' ')
const NO_STAGE = { stage: '', span: '', sofar: '', outcome: '' }
const TILE_FILTER: Record<string, Partial<typeof NO_STAGE>> = { feedback: { stage: 'needs_feedback' }, week: { span: 'week' }, done: { sofar: 'yes', outcome: 'done' }, lost: { sofar: 'yes', outcome: 'lost' } }

const SOON_FIRST = [{ id: 'when', desc: false }]
const LATEST_FIRST = [{ id: 'when', desc: true }]
// The built-in views (the one picker) carry the time rule; the hidden filters below are what they set. No second "Upcoming" dropdown.
const BASE_FILTERS: TableFilter<Appointment>[] = [
  { key: 'stage', label: 'When', hidden: true, options: [{ value: 'upcoming', label: 'Upcoming' }, { value: 'needs_feedback', label: 'Needs feedback' }, { value: 'past', label: 'Past' }], accessor: (a) => stageOf(a) },
  { key: 'status', label: 'Status', more: true, options: ['scheduled', 'completed', 'cancelled', 'no_show'].map((v) => ({ value: v, label: sentence(v) })), accessor: (a) => a.status },
]
const BASE_VIEWS: TableView[] = [
  { id: 'sys:upcoming', name: 'Upcoming', state: { sorting: SOON_FIRST, search: '', filters: { stage: 'upcoming' } } },
  { id: 'sys:needs_feedback', name: 'Needs feedback', state: { sorting: SOON_FIRST, search: '', filters: { stage: 'needs_feedback' } } },
  { id: 'sys:past', name: 'Past', state: { sorting: LATEST_FIRST, search: '', filters: { stage: 'past' } } },
  { id: 'sys:all', name: 'All', state: { sorting: LATEST_FIRST, search: '', filters: {} } },
]

/** Views and filters the ticker opens: they need the company's week, so they exist only once the week is known. */
function weekPieces(w: TickerWindows | null, visit: string) {
  if (!w) return { filters: [] as TableFilter<Appointment>[], views: [] as TableView[] }
  const filters: TableFilter<Appointment>[] = [
    { key: 'span', label: 'Week', hidden: true, options: [{ value: 'week', label: 'On the calendar this week' }], accessor: (a) => (inWeek(a, w) ? 'week' : '') },
    { key: 'sofar', label: 'Week so far', hidden: true, options: [{ value: 'yes', label: 'Yes' }], accessor: (a) => (inSoFar(a, w) ? 'yes' : '') },
    { key: 'outcome', label: 'Outcome', hidden: true, options: [{ value: 'done', label: 'Done' }, { value: 'lost', label: 'No-show or cancelled' }], accessor: (a) => outcomeOf(a.status) },
  ]
  const views: TableView[] = [
    { id: 'sys:week', name: `${visit}s this week`, state: { sorting: SOON_FIRST, search: '', filters: { span: 'week' } } },
    { id: 'sys:done_week', name: 'Done this week', state: { sorting: LATEST_FIRST, search: '', filters: { sofar: 'yes', outcome: 'done' } } },
    { id: 'sys:lost_week', name: 'No-shows & cancelled this week', state: { sorting: LATEST_FIRST, search: '', filters: { sofar: 'yes', outcome: 'lost' } } },
  ]
  return { filters, views }
}

/** The appointments list on the shared DataTable (built-in views replace the old Upcoming / Past / Needs feedback tabs). */
export default function AppointmentsList({ view, visitWord = 'Appointment' }: { /** A tile opened the list on this built-in view (?view=): a system view id. */ view?: string; /** The company's word for one visit ("Estimate visit" / "Inspection"). */ visitWord?: string }) {
  const router = useRouter()
  const [loading, setLoading] = useState(true)
  const [appointments, setAppointments] = useState<Appointment[]>([])
  const [users, setUsers] = useState<User[]>([])
  const [canReassign, setCanReassign] = useState(false)
  const [failed, setFailed] = useState(false)
  const [reassignModal, setReassignModal] = useState<Appointment | null>(null)
  const [newCloserId, setNewCloserId] = useState('')
  const [reassigning, setReassigning] = useState(false)
  // The ticker's numbers and the company's week (null = could not load: dashes on the tiles, and the week views are left out).
  const [stats, setStats] = useState<ApptStats | null>(null)
  const [windows, setWindows] = useState<TickerWindows | null>(null)
  const [statsDone, setStatsDone] = useState(false)
  const [cut, setCut] = useState(false)
  // Days and times read on the company's own clock.
  const [zone, setZone] = useState<string>(CALENDAR_BUSINESS_TZ)
  const group = useMemo(() => ({ column: 'when', of: (a: Appointment) => dayHeading(a.scheduled_for, new Date(), zone) }), [zone])

  const load = useCallback(async () => {
    try {
      // The API caps each filter at 100 rows, and "all" is newest-first, so ask for each view's own slice and merge:
      // otherwise far-future rows push past (needs-feedback) and near-term rows off the end.
      const responses = await Promise.all(['upcoming', 'needs_feedback', 'past'].map((f) => fetch(`/api/appointments?filter=${f}`)))
      if (responses.some((r) => r.status === 401)) {
        router.push('/login')
        return
      }
      if (responses.some((r) => !r.ok)) throw new Error('Failed to load appointments')
      setFailed(false)
      const parts = await Promise.all(responses.map((r) => r.json()))
      const byId = new Map<string, Appointment>()
      for (const part of parts) for (const a of (part.appointments || []) as Appointment[]) byId.set(a.id, a)
      setAppointments(Array.from(byId.values()))
      // The needs-feedback slice is the only one that can be cut off and still matter to a count.
      setCut((parts[1].appointments || []).length >= APPT_LIST_CAP)
      setUsers(parts[0].users || [])
      setCanReassign(!!parts[0].canReassign)
      if (parts[0].time_zone) setZone(parts[0].time_zone)
    } catch (err) {
      console.error('appointments: load failed', err)
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }, [router])
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    let live = true
    fetch('/api/appointments/stats', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (live && j) { setStats(j.stats ?? null); setWindows(j.windows ?? null) } })
      .catch(() => null)
      .finally(() => { if (live) setStatsDone(true) })
    return () => { live = false }
  }, [])
  const pieces = useMemo(() => weekPieces(windows, visitWord), [windows, visitWord])
  const filters = useMemo(() => [...BASE_FILTERS, ...pieces.filters], [pieces])
  const systemViews = useMemo(() => [...BASE_VIEWS.slice(0, 1), ...pieces.views.slice(0, 1), ...BASE_VIEWS.slice(1), ...pieces.views.slice(1)], [pieces])
  // As the page opens: the server's exact counts. Under a search or a filter: the same rules over the rows that match.
  const tiles = (api: TableApi<Appointment>): StatTile[] => {
    const narrowed = !!(api.search || api.chosen.status)
    let shown = stats
    if (narrowed && windows) {
      const rows = api.matching(NO_STAGE)
      const count = rows.filter((a) => stageOf(a) === 'needs_feedback').length
      shown = computeApptStats(rows, windows, { count, capped: cut })
    }
    return appointmentTiles(failed ? null : shown, visitWord, narrowed).map((t) => {
      const patch = { ...NO_STAGE, ...TILE_FILTER[t.key!] }
      return { ...t, keepHint: t.key === 'feedback' && !narrowed, selected: windows || t.key === 'feedback' ? api.selected(patch) : false, onClick: () => { if (windows || t.key === 'feedback') api.pick(patch) } }
    })
  }
  const waitForWeek = view === 'sys:week' || view === 'sys:done_week' || view === 'sys:lost_week'

  const handleReassign = async () => {
    if (!reassignModal || !newCloserId) return
    setReassigning(true)
    try {
      const response = await fetch(`/api/appointments/${reassignModal.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ new_closer_id: newCloserId }),
      })
      if (response.status === 401) {
        router.push('/login')
        return
      }
      if (!response.ok) {
        const data = await response.json().catch(() => ({}))
        throw new Error(data.error || 'Failed to reassign')
      }
      setReassignModal(null)
      setNewCloserId('')
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to reassign')
    } finally {
      setReassigning(false)
    }
  }

  const columns = useMemo<ColumnDef<Appointment, any>[]>(
    () => {
      const said = (a: Appointment) => {
        if (!a.feedback) return null
        const words = a.feedback.setter_feedback || a.feedback.notes
        return <span className="block text-ui-sm font-normal text-ink">{OUTCOME_LABEL[a.feedback.outcome] ?? a.feedback.outcome}{words ? ` — ${words}` : ''}</span>
      }
      const state = (a: Appointment) => {
        const owed = stageOf(a) === 'needs_feedback'
        return <Badge tone={owed ? 'warning' : a.status === 'completed' ? 'success' : a.status === 'no_show' ? 'danger' : 'info'} className="whitespace-nowrap">{owed ? 'Needs feedback' : sentence(a.status)}</Badge>
      }
      return [
        {
          id: 'customer',
          header: 'Customer',
          accessorFn: (a) => `${a.leads?.homeowner_name ?? ''} ${a.address_text ?? ''} ${a.leads?.phone ?? ''}`,
          cell: (c) => {
            const a = c.row.original
            return (
              <span className="block min-w-[16rem]">
                <span className="font-semibold">{a.leads?.homeowner_name || 'Unknown customer'}</span>
                {a.address_text ? <span className="block text-ui-sm font-normal text-ink">{stripCountry(a.address_text)}</span> : null}
                {said(a)}
              </span>
            )
          },
          meta: { mobile: 'title', mobileCell: (a: Appointment) => a.leads?.homeowner_name || 'Unknown customer' },
        },
        { id: 'address', header: 'Address', enableSorting: false, accessorFn: () => '', cell: () => null, meta: { mobile: 'line', desktop: 'hidden', mobileCell: (a: Appointment) => <span className="block whitespace-normal">{stripCountry(a.address_text ?? '')}{said(a)}</span> } },
        { id: 'when', header: 'When', accessorFn: (a) => a.scheduled_for, cell: (c) => <span className="whitespace-nowrap">{formatInTimeZone(c.getValue() as string, zone, 'MMM d, h:mm a')}</span>, meta: { mobile: 'pill', mobileCell: (a: Appointment) => <span className="whitespace-nowrap font-semibold">{formatInTimeZone(a.scheduled_for, zone, 'MMM d, h:mm a')}</span>, groupedCell: (a: Appointment) => <span className="whitespace-nowrap font-semibold">{formatInTimeZone(a.scheduled_for, zone, 'h:mm a')}</span> } },
        { id: 'state', header: 'Status', accessorFn: (a) => (stageOf(a) === 'needs_feedback' ? 'Needs feedback' : sentence(a.status)), cell: (c) => state(c.row.original), meta: { mobile: 'pill' } },
        { id: 'closer', header: 'Closer', accessorFn: (a) => a.closer?.full_name ?? 'Unassigned', cell: (c) => <span className="whitespace-nowrap">{c.getValue() as string}</span>, meta: { mobile: 'pill', mobileCell: (a: Appointment) => <span className="whitespace-nowrap">{a.closer?.full_name?.split(' ')[0] ?? 'Unassigned'}</span> } },
        { id: 'setter', header: 'Set by', accessorFn: (a) => a.setter?.full_name ?? '—', cell: (c) => <span className="whitespace-nowrap">{c.getValue() as string}</span>, meta: { mobile: 'hide', desktop: 'wide' } },
        { id: 'duration', header: 'Length', accessorFn: (a) => a.duration_minutes, cell: (c) => <span className="whitespace-nowrap">{`${c.getValue()} min`}</span>, meta: { mobile: 'hide', desktop: 'wide' } },
        // Phone: an owed outcome is the one thing to do, so its button gets the whole width under the row.
        { id: 'log', header: 'Outcome owed', enableSorting: false, accessorFn: () => '', cell: (c) => (stageOf(c.row.original) === 'needs_feedback' ? <Button asChild variant="secondary" className="w-full"><Link href={feedbackHref(c.row.original)}>Log outcome</Link></Button> : null), meta: { mobile: 'below', desktop: 'hidden' } },
      ]
    },
    [zone]
  )

  const hrefFor = (a: Appointment) => (a.opportunity_id ? `/opportunities/${a.opportunity_id}` : a.lead_id ? `/leads/${a.lead_id}` : undefined)

  // One button: log the outcome when it is owed, otherwise call. The rest is in More.
  const actions = (a: Appointment) => {
    const owed = stageOf(a) === 'needs_feedback'
    const tel = telHref(a.leads?.phone)
    const who = a.leads?.homeowner_name || 'customer'
    const more: MoreMenuItem[] = []
    if (owed && tel) more.push({ key: 'call', label: 'Call', href: tel })
    if (a.status === 'scheduled') {
      if (canReassign) more.push({ key: 'reassign', label: 'Reassign', onSelect: () => { setReassignModal(a); setNewCloserId(a.closer_user_id) } })
      more.push({ key: 'reschedule', label: 'Reschedule', href: `/appointments?reschedule=${a.id}` })
    }
    return (
      <div className="flex items-center justify-end gap-1">
        {owed ? (
          <Button asChild variant="secondary" className="max-sm:hidden"><Link href={feedbackHref(a)}>Log outcome</Link></Button>
        ) : tel ? (
          <Button asChild variant="secondary" className={`max-sm:min-w-tap max-sm:px-0 ${ACTION_COLORS.call}`}>
            <a href={tel} aria-label={`Call ${who}`}><Phone aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} /><span className="max-sm:hidden">Call</span></a>
          </Button>
        ) : null}
        {more.length > 0 ? <MoreMenu icon={<MoreHorizontal className="h-5 w-5" strokeWidth={1.75} />} label={`More for ${who}`} items={more} /> : <span aria-hidden="true" className="inline-block min-w-tap" />}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      {failed ? (
        <LoadFailed what={appointmentsWord(visitWord).toLowerCase()} onRetry={() => { setLoading(true); void load() }} />
      ) : (
      <DataTable
        // The list never waits for the tiles. Only a view that needs the company's week waits for it (that view does not exist before it).
        key={`${view ?? ''}:${waitForWeek ? (statsDone ? 'ready' : 'wait') : 'x'}`}
        columns={columns}
        data={appointments}
        loading={loading || (waitForWeek && !statsDone)}
        tableKey="appointments"
        above={(api) => (api.blank ? null : <section aria-label={`${visitWord}s at a glance`}><StatTiles tiles={tiles(api)} /></section>)}
        group={group}
        noun={[visitWord.toLowerCase(), `${visitWord.toLowerCase()}s`]}
        getRowId={(a) => a.id}
        getRowHref={(a) => hrefFor(a) ?? '#'}
        searchPlaceholder="Name, address or closer"
        filters={filters}
        systemViews={systemViews}
        defaultViewId={view && systemViews.some((v) => v.id === view) ? view : 'sys:upcoming'}
        initialSorting={SOON_FIRST}
        rowActions={actions}
        empty={appointments.length === 0 ? { title: `No ${appointmentsWord(visitWord).toLowerCase()} yet` } : { title: `No ${visitWord.toLowerCase()}s here`, body: 'Try another view or clear the search.' }}
      />
      )}

      <Dialog open={!!reassignModal} onOpenChange={(o) => { if (!o) { setReassignModal(null); setNewCloserId('') } }}>
        <DialogContent title="Reassign appointment" description={`Move the appointment with ${reassignModal?.leads?.homeowner_name || 'this customer'} to a different rep.`}>
          <Select value={newCloserId} onChange={(e) => setNewCloserId(e.target.value)} aria-label="Assign to">
            <option value="">Select a rep…</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.full_name || 'Unknown'} ({u.role})</option>)}
          </Select>
          <DialogFooter>
            <Button variant="secondary" onClick={() => { setReassignModal(null); setNewCloserId('') }}>Cancel</Button>
            <Button onClick={handleReassign} disabled={!newCloserId || newCloserId === reassignModal?.closer_user_id || reassigning}>{reassigning ? 'Reassigning…' : 'Reassign'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
