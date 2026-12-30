'use client'

import { LoadFailed } from '@/components/ui/empty-state'
import CalendarConnectCard from '@/components/CalendarConnectCard'
import { useEffect, useState } from 'react'
import { PHONE_FIELDS } from '@/components/ui/phone-cards'
import SettingsShell, { SettingsSection } from '@/components/admin/SettingsShell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import type { Team } from '@/lib/types/database'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { useOrgProfile } from '@/hooks/useOrgFeatures'
import { roofingOr, t as word } from '@/lib/org-profile'

type AppointmentType = {
  id: string
  name: string
  duration_minutes: number
  buffer_after_minutes?: number | null
  color: string
  description: string | null
  category: 'inspection' | 'close' | 'other'
  active: boolean
  sort_order: number
}

export default function SchedulingPage() {
  const searchParams = useSearchParams()
  /** The company's visit word (roofing: Inspection, unchanged). */
  const orgProfile = useOrgProfile()
  const visit = word(orgProfile, 'inspection')
  const visitLc = visit.toLowerCase()
  const success = searchParams.get('success')
  const error = searchParams.get('error')

  const [teams, setTeams] = useState<Team[]>([])
  const [appointmentTypes, setAppointmentTypes] = useState<AppointmentType[]>([])
  const [loading, setLoading] = useState(true)
  // Queues and appointment types load apart, so one that fails does not hide the other.
  const [teamsFailed, setTeamsFailed] = useState(false)
  const [typesFailed, setTypesFailed] = useState(false)
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null)
  const [showTypeModal, setShowTypeModal] = useState(false)
  const [editingType, setEditingType] = useState<AppointmentType | null>(null)
  const [typeForm, setTypeForm] = useState({
    name: '',
    duration_minutes: 60,
    buffer_after_minutes: 0,
    color: '#3b82f6',
    description: '',
    category: 'inspection' as 'inspection' | 'close' | 'other',
    active: true,
  })

  useEffect(() => {
    if (success === 'calendar_connected') {
      setMessage({ type: 'success', text: 'Calendar connected successfully!' })
    } else if (error) {
      const errorMessages: Record<string, string> = {
        oauth_denied: 'Calendar access was denied',
        missing_params: 'Invalid OAuth response',
        no_profile: 'User profile not found',
        token_storage: 'Failed to save calendar connection',
        callback_failed: 'Calendar connection failed',
        invalid_state: 'Calendar connection expired. Please try again.',
        calendar_switch_blocked: 'Your calendar is the install-scheduling account and has upcoming installs on it, so it cannot be switched yet.',
      }
      setMessage({ type: 'error', text: errorMessages[error] || 'An error occurred' })
    }
  }, [success, error])

  useEffect(() => {
    loadData()
  }, [])

  const loadData = async () => {
    try {
      const read = async (url: string) => {
        try {
          const res = await fetch(url)
          if (!res.ok) throw new Error(`${url} answered ${res.status}`)
          return await res.json()
        } catch (error) {
          console.error('Failed to load scheduling data:', error)
          return null
        }
      }
      const [schedulingData, typesData] = await Promise.all([
        read('/api/admin/scheduling'),
        read('/api/admin/appointment-types'),
      ])

      setTeamsFailed(!schedulingData)
      setTypesFailed(!typesData)
      if (schedulingData) setTeams(schedulingData.teams || [])
      if (typesData) setAppointmentTypes(typesData.appointmentTypes || [])
    } finally {
      setLoading(false)
    }
  }

  const handleSaveType = async () => {
    try {
      const method = editingType ? 'PUT' : 'POST'
      const body = editingType 
        ? { id: editingType.id, ...typeForm }
        : typeForm

      const res = await fetch('/api/admin/appointment-types', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })

      if (!res.ok) {
        const data = await res.json()
        throw new Error(data.error || 'Failed to save')
      }

      await loadData()
      setShowTypeModal(false)
      setEditingType(null)
      setTypeForm({
        name: '',
        duration_minutes: 60,
        buffer_after_minutes: 0,
        color: '#3b82f6',
        description: '',
        category: 'inspection',
        active: true,
      })
      setMessage({ type: 'success', text: `Appointment type ${editingType ? 'updated' : 'created'}` })
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Failed to save appointment type' })
    }
  }

  const handleDeleteType = async (id: string) => {
    if (!(await confirmDialog({ title: 'Delete this appointment type?', destructive: true }))) return

    try {
      const res = await fetch(`/api/admin/appointment-types?id=${id}`, { method: 'DELETE' })
      
      if (!res.ok) {
        const data = await res.json()
        throw new Error(data.error || 'Failed to delete')
      }

      await loadData()
      setMessage({ type: 'success', text: 'Appointment type deleted' })
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Failed to delete appointment type' })
    }
  }

  const openEditModal = (type: AppointmentType) => {
    setEditingType(type)
    setTypeForm({
      name: type.name,
      duration_minutes: type.duration_minutes,
      buffer_after_minutes: type.buffer_after_minutes ?? 0,
      color: type.color,
      description: type.description || '',
      category: type.category,
      active: type.active,
    })
    setShowTypeModal(true)
  }

  const openCreateModal = () => {
    setEditingType(null)
    setTypeForm({
      name: '',
      duration_minutes: 60,
      buffer_after_minutes: 0,
      color: '#3b82f6',
      description: '',
      category: 'inspection',
      active: true,
    })
    setShowTypeModal(true)
  }

  /** One list for each kind of appointment type: the same row, Edit and Delete. */
  const typeGroup = (heading: string, types: AppointmentType[], none: string) => (
    <div>
      <h3 className="text-ui-base font-semibold text-ink">{heading}</h3>
      {types.length === 0 ? (
        <p className="mt-1 text-ui-base text-ink">{none}</p>
      ) : (
        <ul className="mt-1 divide-y divide-surface-line">
          {types.map((type) => (
            <li key={type.id} className="flex items-center gap-3 py-1.5">
              <span aria-hidden="true" className={`h-3.5 w-3.5 shrink-0 rounded-full ${type.active ? '' : 'bg-gray-400'}`} style={type.active ? { backgroundColor: type.color } : undefined} />
              <div className="min-w-0 flex-1 break-words">
                <p className="font-semibold text-ink">{type.name} {!type.active && <Badge>Inactive</Badge>}</p>
                <p className="text-ui-sm text-ink">
                  {type.duration_minutes} min
                  {(type.buffer_after_minutes ?? 0) > 0 ? ` · ${type.buffer_after_minutes} min kept free after` : ''}
                  {type.description && ` · ${type.description}`}
                </p>
              </div>
              <div className="flex shrink-0 gap-1">
                <Button variant="secondary" size="sm" aria-label={`Edit ${type.name}`} onClick={() => openEditModal(type)}>Edit</Button>
                <Button variant="ghost" size="sm" aria-label={`Delete ${type.name}`} onClick={() => handleDeleteType(type.id)}>Delete</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
  const ofKind = (category: AppointmentType['category']) => appointmentTypes.filter((t) => t.category === category)

  return (
    <SettingsShell title="Scheduling settings" subtitle="Your calendar, appointment types and who gets the next booking.">
      <div className={`flex flex-col gap-6 ${PHONE_FIELDS}`}>
        {message && (
          <div className={`rounded-ui p-4 ${message.type === 'success' ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-800'}`}>
            {message.text}
          </div>
        )}

        {loading ? (
          <p className="text-ui-base text-ink">Loading...</p>
        ) : (
          <>
            {/* Calendar Connection: the one shared card (same as Settings → Calendar) */}
            <SettingsSection title="Calendar" description="A connected calendar is checked for free time and gets each appointment.">
              <CalendarConnectCard />
            </SettingsSection>

            <SettingsSection
              title="Appointment types"
              description="How long each kind of appointment takes, and the time kept free after it."
              action={<Button onClick={openCreateModal}>Add appointment type</Button>}
            >
              {typesFailed ? <LoadFailed what="appointment types" onRetry={() => { setLoading(true); void loadData() }} /> : <>
                {typeGroup(`${visit} appointments`, ofKind('inspection'), `No ${visitLc} types yet.`)}
                {typeGroup('Close appointments', ofKind('close'), 'No close appointment types yet.')}
                {ofKind('other').length > 0 ? typeGroup('Other appointments', ofKind('other'), '') : null}
              </>}
            </SettingsSection>

            <SettingsSection
              title="Round-robin queues"
              description={`Each team has a list of closers. A new ${roofingOr(orgProfile, 'inspection', visitLc)} goes to the next one who is free.`}
            >
              {teamsFailed ? (
                <LoadFailed what="queues" onRetry={() => { setLoading(true); void loadData() }} />
              ) : teams.length === 0 ? (
                <p className="text-ui-base text-ink">No teams created yet.</p>
              ) : (
                <ul className="divide-y divide-surface-line">
                  {teams.map((team) => (
                    <li key={team.id}>
                      <Link href={`/admin/teams/${team.id}/closers`} className="flex min-h-14 items-center justify-between gap-3 py-2 hover:bg-inset">
                        <span className="min-w-0 break-words font-semibold text-ink">{team.name}</span>
                        <span className="shrink-0 text-ui-sm font-semibold text-ink underline underline-offset-2">Manage closer queue</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
              <details>
                <summary className="flex min-h-tap cursor-pointer items-center font-semibold text-ink">How booking works</summary>
                <ol className="ml-5 list-decimal space-y-1 text-ui-sm text-ink">
                  <li>{roofingOr(orgProfile, 'Canvasser schedules an inspection from the canvass map', `A ${visitLc} is booked from the lead`)}</li>
                  <li>The team&apos;s closer queue is checked in order</li>
                  <li>Each closer&apos;s Google Calendar is checked for free time</li>
                  <li>The first free closer gets the appointment</li>
                  <li>The calendar event is made</li>
                  <li>The lead becomes an opportunity for that closer</li>
                </ol>
              </details>
            </SettingsSection>
          </>
        )}

        {/* Appointment Type Modal */}
        {showTypeModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 overflow-y-auto bg-black/50">
            <div className="bg-white rounded-xl shadow-xl max-w-md w-full max-h-[min(90vh,calc(100dvh-2rem))] flex flex-col overflow-hidden">
              <h3 className="text-lg font-semibold text-gray-900 px-6 pt-6 pb-2 flex-shrink-0">
                {editingType ? 'Edit appointment type' : 'New appointment type'}
              </h3>

              <div className="space-y-4 px-6 overflow-y-auto min-h-0 flex-1 py-2">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Name</label>
                  <input
                    type="text"
                    value={typeForm.name}
                    onChange={(e) => setTypeForm({ ...typeForm, name: e.target.value })}
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900"
                    placeholder="e.g., Initial Inspection"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Category</label>
                  <select
                    value={typeForm.category}
                    onChange={(e) => setTypeForm({ ...typeForm, category: e.target.value as 'inspection' | 'close' | 'other' })}
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900"
                  >
                    <option value="inspection">{`${visit} (Setter schedules)`}</option>
                    <option value="close">Close appointment (the closer books it)</option>
                    <option value="other">Other</option>
                  </select>
                  <p className="text-xs text-gray-700 mt-1">
                    {typeForm.category === 'inspection' && roofingOr(orgProfile, 'Used when setters schedule appointments from the canvass app', 'Used when setters schedule appointments')}
                    {typeForm.category === 'close' && 'Used when closers book a follow-up or close appointment'}
                    {typeForm.category === 'other' && 'General purpose appointment type'}
                  </p>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Duration (minutes)</label>
                  <select
                    value={typeForm.duration_minutes}
                    onChange={(e) => setTypeForm({ ...typeForm, duration_minutes: parseInt(e.target.value, 10) })}
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900"
                  >
                    <option value={15}>15 minutes</option>
                    <option value={30}>30 minutes</option>
                    <option value={45}>45 minutes</option>
                    <option value={60}>1 hour</option>
                    <option value={90}>1.5 hours</option>
                    <option value={120}>2 hours</option>
                    <option value={180}>3 hours</option>
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Buffer after slot (minutes)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={480}
                    step={5}
                    value={typeForm.buffer_after_minutes}
                    onChange={(e) =>
                      setTypeForm({
                        ...typeForm,
                        buffer_after_minutes: Math.max(0, parseInt(e.target.value, 10) || 0),
                      })
                    }
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900"
                  />
                  <p className="text-xs text-gray-700 mt-1">
                    Time kept free after the appointment. {visit} feedback is still asked for at the start time.
                    A type with no row here uses the company&apos;s usual gap.
                  </p>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Color</label>
                  <div className="flex items-center gap-3">
                    <input
                      type="color"
                      value={typeForm.color}
                      onChange={(e) => setTypeForm({ ...typeForm, color: e.target.value })}
                      className="w-10 h-10 rounded border border-gray-300 cursor-pointer max-sm:h-11 max-sm:w-11 max-sm:shrink-0"
                    />
                    <div className="flex gap-2 max-sm:flex-wrap">
                      {['#3b82f6', '#22c55e', '#ef4444', '#f59e0b', '#8b5cf6', '#ec4899'].map((color) => (
                        <button
                          key={color}
                          type="button"
                          onClick={() => setTypeForm({ ...typeForm, color })}
                          className={`w-6 h-6 rounded-full border-2 ${typeForm.color === color ? 'border-gray-900' : 'border-transparent'}`}
                          style={{ backgroundColor: color }}
                        />
                      ))}
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Description (optional)</label>
                  <input
                    type="text"
                    value={typeForm.description}
                    onChange={(e) => setTypeForm({ ...typeForm, description: e.target.value })}
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900"
                    placeholder="Brief description"
                  />
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="active"
                    checked={typeForm.active}
                    onChange={(e) => setTypeForm({ ...typeForm, active: e.target.checked })}
                    className="w-4 h-4 rounded border-gray-300 text-brand-700"
                  />
                  <label htmlFor="active" className="text-sm text-gray-700">Active</label>
                </div>
              </div>

              <div className="flex justify-end gap-3 px-6 pb-6 pt-4 border-t border-gray-100 flex-shrink-0 bg-white">
                <button
                  onClick={() => {
                    setShowTypeModal(false)
                    setEditingType(null)
                  }}
                  className="px-4 py-2 text-gray-700 hover:bg-gray-100 rounded-lg font-medium"
                >
                  Cancel
                </button>
                <button
                  onClick={handleSaveType}
                  disabled={!typeForm.name}
                  className="px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 font-medium disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
                >
                  {editingType ? 'Save Changes' : 'Create'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </SettingsShell>
  )
}
