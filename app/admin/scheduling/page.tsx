'use client'

import CalendarConnectCard from '@/components/CalendarConnectCard'
import { useEffect, useState } from 'react'
import Nav from '@/components/Nav'
import { PHONE_FIELDS } from '@/components/ui/phone-cards'
import SettingsBackLink from '@/components/admin/SettingsBackLink'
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
      const [schedulingRes, typesRes] = await Promise.all([
        fetch('/api/admin/scheduling'),
        fetch('/api/admin/appointment-types'),
      ])
      
      const schedulingData = await schedulingRes.json()
      const typesData = await typesRes.json()
      
      if (!schedulingRes.ok) {
        console.error('Failed to load scheduling data:', schedulingData.error)
        setLoading(false)
        return
      }

      setTeams(schedulingData.teams || [])
      setAppointmentTypes(typesData.appointmentTypes || [])
    } catch (error) {
      console.error('Failed to load scheduling data:', error)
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

  return (
    <div className="min-h-screen bg-gray-50">
      <Nav />
      <div className={`max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 max-sm:py-3 ${PHONE_FIELDS}`}>
        <div className="mb-8 max-sm:mb-3">
          <SettingsBackLink />
          <h1 className="look-h1 text-ui-title text-ink">Scheduling Settings</h1>
          <p className="mt-1 text-gray-600 max-sm:hidden">
            Connect your Google Calendar for automatic appointment scheduling
          </p>
        </div>

        {message && (
          <div className={`mb-6 p-4 rounded-lg ${
            message.type === 'success' ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'
          }`}>
            {message.text}
          </div>
        )}

        {loading ? (
          <div className="bg-white rounded-xl shadow-sm border p-8 text-center text-gray-700">
            Loading...
          </div>
        ) : (
          <div className="space-y-6">
            {/* Calendar Connection: the one shared card (same as Settings → Calendar) */}
            <div className="bg-white rounded-xl shadow-sm border p-6 max-sm:p-4">
              <h2 className="text-lg font-semibold text-gray-900 mb-4">Calendar</h2>
              <p className="text-sm text-gray-700 mb-4">Connected calendars check your availability, create events for appointments and respect buffer times.</p>
              <CalendarConnectCard />
            </div>

            {/* Appointment Types */}
            <div className="bg-white rounded-xl shadow-sm border p-6 max-sm:p-4">
              <div className="flex items-center justify-between mb-4 max-sm:flex-col max-sm:items-stretch max-sm:gap-2">
                <div>
                  <h2 className="text-lg font-semibold text-gray-900">Appointment Types</h2>
                  <p className="text-sm text-gray-700">
                    Durations and &quot;buffer after&quot; minutes here drive {roofingOr(orgProfile, 'canvass scheduling', 'visit scheduling')}, {visitLc} feedback
                    timing, close scheduling (including round-robin), reschedules, and follow-ups—matching by
                    category and name. Falls back to the org default gap between appointments when unset.
                  </p>
                </div>
                <button
                  onClick={openCreateModal}
                  className="px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 font-medium text-sm"
                >
                  Add Type
                </button>
              </div>

              {/* Inspection Types (Setter) */}
              <div className="mb-6">
                <h3 className="text-sm font-medium text-gray-700 mb-3 flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-blue-500"></span>
                  {visit} Types (Setter schedules)
                </h3>
                <div className="space-y-2">
                  {appointmentTypes.filter(t => t.category === 'inspection').length === 0 ? (
                    <p className="text-gray-600 text-sm italic">No {visitLc} types configured</p>
                  ) : (
                    appointmentTypes.filter(t => t.category === 'inspection').map((type) => (
                      <div
                        key={type.id}
                        className="flex items-center justify-between p-3 rounded-lg border border-gray-200 hover:border-gray-300 max-sm:gap-2 max-sm:break-words"
                      >
                        <div className="flex items-center gap-3 max-sm:min-w-0 max-sm:flex-wrap max-sm:gap-y-1 max-sm:[&>div:nth-child(2)]:min-w-0 max-sm:[&>div:nth-child(2)]:basis-24 max-sm:[&>div:nth-child(2)]:grow">
                          <div 
                            className="w-4 h-4 rounded-full max-sm:shrink-0" 
                            style={{ backgroundColor: type.color }}
                          />
                          <div>
                            <p className="font-medium text-gray-900">{type.name}</p>
                            <p className="text-sm text-gray-700">
                              {type.duration_minutes} min
                              {(type.buffer_after_minutes ?? 0) > 0
                                ? ` · +${type.buffer_after_minutes} min after slot`
                                : ''}
                              {type.description && ` • ${type.description}`}
                            </p>
                          </div>
                          {!type.active && (
                            <span className="px-2 py-0.5 text-xs bg-gray-100 text-gray-700 rounded">Inactive</span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => openEditModal(type)}
                            className="p-2 text-gray-600 hover:text-brand-700 hover:bg-brand-50 rounded"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
                            </svg>
                          </button>
                          <button
                            onClick={() => handleDeleteType(type.id)}
                            className="p-2 text-gray-600 hover:text-red-600 hover:bg-red-50 rounded"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                            </svg>
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Close Types (Closer) */}
              <div className="mb-6">
                <h3 className="text-sm font-medium text-gray-700 mb-3 flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-red-500"></span>
                  Close Types (Closer schedules from flow cards)
                </h3>
                <div className="space-y-2">
                  {appointmentTypes.filter(t => t.category === 'close').length === 0 ? (
                    <p className="text-gray-600 text-sm italic">No close types configured</p>
                  ) : (
                    appointmentTypes.filter(t => t.category === 'close').map((type) => (
                      <div
                        key={type.id}
                        className="flex items-center justify-between p-3 rounded-lg border border-gray-200 hover:border-gray-300 max-sm:gap-2 max-sm:break-words"
                      >
                        <div className="flex items-center gap-3 max-sm:min-w-0 max-sm:flex-wrap max-sm:gap-y-1 max-sm:[&>div:nth-child(2)]:min-w-0 max-sm:[&>div:nth-child(2)]:basis-24 max-sm:[&>div:nth-child(2)]:grow">
                          <div 
                            className="w-4 h-4 rounded-full max-sm:shrink-0" 
                            style={{ backgroundColor: type.color }}
                          />
                          <div>
                            <p className="font-medium text-gray-900">{type.name}</p>
                            <p className="text-sm text-gray-700">
                              {type.duration_minutes} min
                              {(type.buffer_after_minutes ?? 0) > 0
                                ? ` · +${type.buffer_after_minutes} min after slot`
                                : ''}
                              {type.description && ` • ${type.description}`}
                            </p>
                          </div>
                          {!type.active && (
                            <span className="px-2 py-0.5 text-xs bg-gray-100 text-gray-700 rounded">Inactive</span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => openEditModal(type)}
                            className="p-2 text-gray-600 hover:text-brand-700 hover:bg-brand-50 rounded"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
                            </svg>
                          </button>
                          <button
                            onClick={() => handleDeleteType(type.id)}
                            className="p-2 text-gray-600 hover:text-red-600 hover:bg-red-50 rounded"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                            </svg>
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Other Types */}
              {appointmentTypes.filter(t => t.category === 'other').length > 0 && (
                <div>
                  <h3 className="text-sm font-medium text-gray-700 mb-3 flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-gray-500"></span>
                    Other Types
                  </h3>
                  <div className="space-y-2">
                    {appointmentTypes.filter(t => t.category === 'other').map((type) => (
                      <div
                        key={type.id}
                        className="flex items-center justify-between p-3 rounded-lg border border-gray-200 hover:border-gray-300 max-sm:gap-2 max-sm:break-words"
                      >
                        <div className="flex items-center gap-3 max-sm:min-w-0 max-sm:flex-wrap max-sm:gap-y-1 max-sm:[&>div:nth-child(2)]:min-w-0 max-sm:[&>div:nth-child(2)]:basis-24 max-sm:[&>div:nth-child(2)]:grow">
                          <div 
                            className="w-4 h-4 rounded-full max-sm:shrink-0" 
                            style={{ backgroundColor: type.color }}
                          />
                          <div>
                            <p className="font-medium text-gray-900">{type.name}</p>
                            <p className="text-sm text-gray-700">
                              {type.duration_minutes} min
                              {(type.buffer_after_minutes ?? 0) > 0
                                ? ` · +${type.buffer_after_minutes} min after slot`
                                : ''}
                              {type.description && ` • ${type.description}`}
                            </p>
                          </div>
                          {!type.active && (
                            <span className="px-2 py-0.5 text-xs bg-gray-100 text-gray-700 rounded">Inactive</span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => openEditModal(type)}
                            className="p-2 text-gray-600 hover:text-brand-700 hover:bg-brand-50 rounded"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
                            </svg>
                          </button>
                          <button
                            onClick={() => handleDeleteType(type.id)}
                            className="p-2 text-gray-600 hover:text-red-600 hover:bg-red-50 rounded"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                            </svg>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Team Closer Queues */}
            <div className="bg-white rounded-xl shadow-sm border p-6 max-sm:p-4">
              <h2 className="text-lg font-semibold text-gray-900 mb-4">Round-Robin Queues</h2>
              <p className="text-gray-600 mb-4">
                Manage closer queues for each team. When {roofingOr(orgProfile, 'a canvasser schedules an inspection', `someone books a ${visitLc}`)}, 
                the system assigns it to the next available closer in the queue.
              </p>
              
              {teams.length === 0 ? (
                <p className="text-gray-700 italic">No teams created yet.</p>
              ) : (
                <div className="space-y-2">
                  {teams.map((team) => (
                    <Link
                      key={team.id}
                      href={`/admin/teams/${team.id}/closers`}
                      className="flex items-center justify-between p-4 rounded-lg border border-gray-200 hover:border-brand-200 hover:bg-brand-50/50 transition-colors"
                    >
                      <div>
                        <p className="font-medium text-gray-900">{team.name}</p>
                        <p className="text-sm text-gray-700">Manage closer queue</p>
                      </div>
                      <svg className="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                      </svg>
                    </Link>
                  ))}
                </div>
              )}
            </div>

            {/* How it Works */}
            <div className="bg-blue-50 rounded-xl p-6">
              <h3 className="font-semibold text-blue-900 mb-3">How Scheduling Works</h3>
              <ol className="text-sm text-blue-800 space-y-2 list-decimal ml-4">
                <li>{roofingOr(orgProfile, 'Canvasser schedules an inspection from the canvass map', `A ${visitLc} is booked from the lead`)}</li>
                <li>System checks the team&apos;s closer queue (priority order)</li>
                <li>For each closer, checks Google Calendar availability</li>
                <li>First available closer gets assigned the appointment</li>
                <li>Calendar event is created automatically</li>
                <li>Lead is converted to an Opportunity assigned to that closer</li>
              </ol>
            </div>
          </div>
        )}

        {/* Appointment Type Modal */}
        {showTypeModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 overflow-y-auto bg-black/50">
            <div className="bg-white rounded-xl shadow-xl max-w-md w-full max-h-[min(90vh,calc(100dvh-2rem))] flex flex-col overflow-hidden">
              <h3 className="text-lg font-semibold text-gray-900 px-6 pt-6 pb-2 flex-shrink-0">
                {editingType ? 'Edit Appointment Type' : 'New Appointment Type'}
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
                    <option value="close">Close (Closer schedules from flow cards)</option>
                    <option value="other">Other</option>
                  </select>
                  <p className="text-xs text-gray-700 mt-1">
                    {typeForm.category === 'inspection' && roofingOr(orgProfile, 'Used when setters schedule appointments from the canvass app', 'Used when setters schedule appointments')}
                    {typeForm.category === 'close' && 'Used when closers schedule follow-up or close appointments from flow cards'}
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
                    Minutes after the slot end for scheduling spacing. {visit} feedback prompts at appointment
                    start, not after this buffer. If no matching type row exists, the org default gap between
                    appointments is used instead.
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
    </div>
  )
}
