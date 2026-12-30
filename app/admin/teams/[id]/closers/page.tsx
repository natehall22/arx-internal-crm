'use client'

import { LoadFailed } from '@/components/ui/empty-state'
import { useEffect, useState, useCallback } from 'react'
import Nav from '@/components/Nav'
import BackLink from '@/components/BackLink'
import type { Team, User, TeamCloserQueue } from '@/lib/types/database'
import { confirmDialog } from '@/components/ui/confirm-dialog'

type CloserWithQueue = User & {
  queue?: TeamCloserQueue
}

export default function CloserQueuePage({ params }: { params: { id: string } }) {
  const teamId = params.id

  const [team, setTeam] = useState<Team | null>(null)
  const [closers, setClosers] = useState<CloserWithQueue[]>([])
  const [availableUsers, setAvailableUsers] = useState<User[]>([])
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showAddModal, setShowAddModal] = useState(false)
  const [selectedUserId, setSelectedUserId] = useState('')
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null)
  const [canEditBuffers, setCanEditBuffers] = useState(false)

  useEffect(() => {
    loadData()
  }, [teamId])

  const loadData = async () => {
    // Use API to load team (bypasses RLS issues)
    try {
      const response = await fetch(`/api/admin/data?resource=teams`)
      console.log('Closer queue - API response status:', response.status)
      
      if (!response.ok) {
        console.error('Closer queue - API response not ok:', response.status)
        setLoadFailed(true)
        setLoading(false)
        return
      }
      
      const data = await response.json()
      setLoadFailed(false)
      console.log('Closer queue - API returned teams:', data.teams?.length, 'teams')
      console.log('Closer queue - Looking for team ID:', teamId)
      
      const team = data.teams?.find((t: any) => t.id === teamId)
      console.log('Closer queue - Found team:', team ? team.name : 'NOT FOUND')
      
      if (!team) {
        setError('Team not found')
        setLoading(false)
        return
      }
      
      setTeam(team)
      await loadQueueData(teamId)
    } catch (e) {
      console.error('Closer queue - Failed to load team:', e)
      setLoadFailed(true)
      setLoading(false)
    }
  }
  
  const loadQueueData = async (teamIdToLoad: string) => {
    try {
      console.log('Closer queue - Loading queue data for team:', teamIdToLoad)
      
      // Load closer queue via API to bypass RLS
      const queueResponse = await fetch(`/api/admin/team-closer-queue?team_id=${teamIdToLoad}`)
      
      if (!queueResponse.ok) {
        console.error('Closer queue - Failed to fetch queue:', queueResponse.status)
        setLoadFailed(true)
        setLoading(false)
        return
      }
      
      const queueApiData = await queueResponse.json()
      const queueData = queueApiData.queue || []
      setCanEditBuffers(Boolean(queueApiData.canEditBuffers))
      
      console.log('Closer queue - Queue from API:', queueData.length, 'closers')

      const closersWithQueue: CloserWithQueue[] = queueData.map((q: any) => ({
        ...q.users,
        queue: {
          id: q.id,
          org_id: q.org_id,
          team_id: q.team_id,
          user_id: q.user_id,
          priority: q.priority,
          buffer_minutes: q.buffer_minutes,
          buffer_before: q.buffer_before ?? 0,
          buffer_after: q.buffer_after ?? q.buffer_minutes ?? 15,
          active: q.active,
          last_assigned_at: q.last_assigned_at,
          created_at: q.created_at,
          updated_at: q.updated_at,
        }
      }))

      setClosers(closersWithQueue)

      // Load available users via API to bypass RLS
      console.log('Closer queue - Fetching users via API')
      const usersResponse = await fetch('/api/admin/data?resource=users')
      
      if (!usersResponse.ok) {
        console.error('Closer queue - Failed to fetch users:', usersResponse.status)
        setLoading(false)
        return
      }
      
      const usersApiData = await usersResponse.json()
      const usersData = usersApiData.users || []
      
      console.log('Closer queue - Users from API:', usersData.length)

      // Filter to users who can receive appointments:
      // - Users with can_receive_appointments = true (explicitly enabled)
      // - Users with can_receive_appointments = null AND sales roles (default behavior)
      const queueUserIds = closersWithQueue.map(c => c.id)
      const appointmentEligibleRoles = ['sales_rep', 'rep', 'closer', 'sales_manager', 'regional_manager', 'admin']
      const available = (usersData || []).filter((u: any) => {
        if (queueUserIds.includes(u.id)) return false
        if (u.can_receive_appointments === false) return false
        if (u.can_receive_appointments === true) return true
        return appointmentEligibleRoles.includes(u.role)
      })
      
      console.log('Closer queue - Available users after filtering:', available.map((u: any) => ({ name: u.full_name, role: u.role, can_receive: u.can_receive_appointments })))
      setAvailableUsers(available)

      setLoading(false)
    } catch (e) {
      console.error('Closer queue - loadQueueData error:', e)
      setLoading(false)
    }
  }

  const handleDragStart = (index: number) => {
    setDraggedIndex(index)
  }

  const handleDragOver = (e: React.DragEvent, index: number) => {
    e.preventDefault()
    if (draggedIndex === null || draggedIndex === index) return

    const newClosers = [...closers]
    const draggedItem = newClosers[draggedIndex]
    newClosers.splice(draggedIndex, 1)
    newClosers.splice(index, 0, draggedItem)
    
    setClosers(newClosers)
    setDraggedIndex(index)
  }

  const handleDragEnd = async () => {
    if (draggedIndex === null) return
    setDraggedIndex(null)

    // Save new priorities through the queue route (team admins; this company's queue rows only).
    setSaving(true)
    let failed = false
    for (let i = 0; i < closers.length; i++) {
      const closer = closers[i]
      if (closer.queue && closer.queue.priority !== i) {
        const res = await fetch('/api/admin/team-closer-queue', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: closer.queue.id, priority: i }),
        }).catch(() => null)
        if (!res || !res.ok) failed = true
      }
    }
    if (failed) setError('Could not save the new order. Refresh and try again.')
    await loadQueueData(teamId)
    setSaving(false)
  }

  const handleAddCloser = async () => {
    if (!selectedUserId) {
      setError('Select a user to add')
      return
    }

    setSaving(true)
    setError(null)

    try {
      const response = await fetch('/api/admin/team-closer-queue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          team_id: teamId,
          user_id: selectedUserId,
          buffer_minutes: 30, // Default 30 min buffer
        }),
      })

      if (!response.ok) {
        const data = await response.json()
        setError(data.error || 'Failed to add closer')
      } else {
        setShowAddModal(false)
        setSelectedUserId('')
        await loadData()
      }
    } catch (e) {
      setError('Failed to add closer')
    }
    setSaving(false)
  }

  const handleRemoveCloser = async (closer: CloserWithQueue) => {
    if (!closer.queue) return
    if (!(await confirmDialog({ title: `Remove ${closer.full_name || 'this user'} from the closer queue?`, destructive: true }))) return

    try {
      const response = await fetch(`/api/admin/team-closer-queue?id=${closer.queue.id}`, {
        method: 'DELETE',
      })

      if (!response.ok) {
        setError('Failed to remove closer')
      } else {
        await loadData()
      }
    } catch (e) {
      setError('Failed to remove closer')
    }
  }

  const handleToggleActive = async (closer: CloserWithQueue) => {
    if (!closer.queue) return

    try {
      const response = await fetch('/api/admin/team-closer-queue', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: closer.queue.id,
          active: !closer.queue.active,
        }),
      })

      if (!response.ok) {
        setError('Failed to update closer')
      } else {
        await loadData()
      }
    } catch (e) {
      setError('Failed to update closer')
    }
  }

  const handleUpdateBuffer = async (closer: CloserWithQueue, field: 'buffer_before' | 'buffer_after', minutes: number) => {
    if (!closer.queue || !canEditBuffers) return

    try {
      await fetch('/api/admin/team-closer-queue', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: closer.queue.id,
          [field]: minutes,
        }),
      })
      await loadData()
    } catch (e) {
      console.error('Failed to update buffer:', e)
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-surface-subtle">
        <Nav />
        <div className="max-w-4xl mx-auto px-4 py-8">
          <div className="look-card rounded-card border border-surface-line bg-surface shadow-card p-8 text-center text-ink">
            Loading...
          </div>
        </div>
      </div>
    )
  }

  if (loadFailed) {
    return (
      <div className="min-h-screen bg-surface-subtle">
        <Nav />
        <div className="max-w-4xl mx-auto px-4 py-8">
          <BackLink href="/admin/teams" label="Teams" />
          <LoadFailed what="queue" onRetry={() => { setLoading(true); void loadData() }} />
        </div>
      </div>
    )
  }

  if (!team) {
    return (
      <div className="min-h-screen bg-surface-subtle">
        <Nav />
        <div className="max-w-4xl mx-auto px-4 py-8">
          <div className="look-card rounded-card border border-surface-line bg-surface shadow-card p-8 text-center">
            <p className="text-red-600 mb-4">Team not found</p>
            <BackLink href="/admin/teams" label="Teams" className="justify-center" />
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="flex items-center justify-between mb-8">
          <div>
            <BackLink href="/admin/teams" label="Teams" />
            <p className="text-sm text-ink">{team.name}</p>
            <h1 className="look-h1 text-ui-title text-ink">Closer Queue</h1>
            <p className="mt-1 text-ink">
              Drag to reorder priority. Higher position = assigned first.
            </p>
          </div>
          <button
            onClick={() => setShowAddModal(true)}
            disabled={availableUsers.length === 0}
            className="px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 font-medium disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400 disabled:cursor-not-allowed"
          >
            + Add Closer
          </button>
        </div>

        {error && (
          <div className="mb-6 p-4 bg-red-50 text-red-700 rounded-lg">
            {error}
          </div>
        )}

        {saving && (
          <div className="mb-6 p-4 bg-blue-50 text-blue-700 rounded-lg">
            Saving changes...
          </div>
        )}

        {!canEditBuffers && (
          <div className="mb-6 p-4 bg-amber-50 text-amber-800 rounded-lg">
            Buffer settings are view-only. Only admins can edit buffer before/after values.
          </div>
        )}

        {closers.length === 0 ? (
          <div className="look-card rounded-card border border-surface-line bg-surface shadow-card p-8 text-center">
            <div className="text-ink mb-4">
              <svg className="w-12 h-12 mx-auto" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
              </svg>
            </div>
            <h3 className="text-lg font-medium text-ink mb-1">No closers in queue</h3>
            <p className="text-ink mb-4">
              Add sales reps to the round-robin queue for automatic appointment assignment.
            </p>
            {availableUsers.length > 0 && (
              <button
                onClick={() => setShowAddModal(true)}
                className="px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 font-medium"
              >
                Add First Closer
              </button>
            )}
          </div>
        ) : (
          <div className="look-card rounded-card border border-surface-line bg-surface shadow-card overflow-hidden">
            <div className="px-6 py-4 border-b bg-gray-50">
              <div className="grid grid-cols-12 gap-4 text-xs font-medium text-ink">
                <div className="col-span-1">#</div>
                <div className="col-span-3">Closer</div>
                <div className="col-span-2">Status</div>
                <div className="col-span-2">Buffer Before</div>
                <div className="col-span-2">Buffer After</div>
                <div className="col-span-2">Actions</div>
              </div>
            </div>
            <div className="divide-y">
              {closers.map((closer, index) => (
                <div
                  key={closer.id}
                  draggable
                  onDragStart={() => handleDragStart(index)}
                  onDragOver={(e) => handleDragOver(e, index)}
                  onDragEnd={handleDragEnd}
                  className={`px-6 py-4 cursor-move hover:bg-gray-50 transition-colors ${
                    draggedIndex === index ? 'bg-brand-50' : ''
                  } ${!closer.queue?.active ? 'opacity-50' : ''}`}
                >
                  <div className="grid grid-cols-12 gap-4 items-center">
                    <div className="col-span-1">
                      <div className="w-8 h-8 rounded-full bg-gray-100 flex items-center justify-center text-sm font-medium text-ink">
                        {index + 1}
                      </div>
                    </div>
                    <div className="col-span-3">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-full bg-brand-100 text-brand-700 flex items-center justify-center font-medium">
                          {closer.full_name?.charAt(0) || '?'}
                        </div>
                        <div>
                          <p className="font-medium text-ink">{closer.full_name || 'Unknown'}</p>
                          <p className="text-sm text-ink truncate max-w-[120px]">{closer.email}</p>
                        </div>
                      </div>
                    </div>
                    <div className="col-span-2">
                      <button
                        onClick={() => handleToggleActive(closer)}
                        className={`px-3 py-1 rounded-full text-xs font-medium ${
                          closer.queue?.active
                            ? 'bg-green-100 text-green-700'
                            : 'bg-gray-100 text-ink'
                        }`}
                      >
                        {closer.queue?.active ? 'Active' : 'Paused'}
                      </button>
                    </div>
                    <div className="col-span-2">
                      {canEditBuffers ? (
                        <select
                          value={closer.queue?.buffer_before ?? 0}
                          onChange={(e) => handleUpdateBuffer(closer, 'buffer_before', parseInt(e.target.value))}
                          className="w-full px-2 py-2 border border-gray-300 rounded-lg text-sm bg-white"
                        >
                          <option value={0}>None</option>
                          <option value={15}>15 min</option>
                          <option value={30}>30 min</option>
                          <option value={45}>45 min</option>
                        </select>
                      ) : (
                        <div className="px-2 py-2 border border-surface-line rounded-lg text-sm bg-gray-50 text-ink">
                          {(closer.queue?.buffer_before ?? 0) === 0 ? 'None' : `${closer.queue?.buffer_before ?? 0} min`}
                        </div>
                      )}
                    </div>
                    <div className="col-span-2">
                      {canEditBuffers ? (
                        <select
                          value={closer.queue?.buffer_after ?? 15}
                          onChange={(e) => handleUpdateBuffer(closer, 'buffer_after', parseInt(e.target.value))}
                          className="w-full px-2 py-2 border border-gray-300 rounded-lg text-sm bg-white"
                        >
                          <option value={0}>None</option>
                          <option value={15}>15 min</option>
                          <option value={30}>30 min</option>
                          <option value={45}>45 min</option>
                        </select>
                      ) : (
                        <div className="px-2 py-2 border border-surface-line rounded-lg text-sm bg-gray-50 text-ink">
                          {(closer.queue?.buffer_after ?? 15) === 0 ? 'None' : `${closer.queue?.buffer_after ?? 15} min`}
                        </div>
                      )}
                    </div>
                    <div className="col-span-2 flex items-center gap-2">
                      <button
                        onClick={() => handleRemoveCloser(closer)}
                        className="p-2 text-ink hover:text-red-600 rounded-lg hover:bg-red-50"
                        title="Remove from queue"
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                        </svg>
                      </button>
                      <div className="text-ink cursor-move" title="Drag to reorder">
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 8h16M4 16h16" />
                        </svg>
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="mt-6 p-4 bg-blue-50 rounded-lg">
          <h3 className="font-medium text-blue-900 mb-2">How Round-Robin Works</h3>
          <ul className="text-sm text-blue-800 space-y-1">
            <li>1. When a canvasser schedules an inspection, the system checks this queue</li>
            <li>2. The first active closer with availability (based on Google Calendar) is assigned</li>
            <li>3. Buffer time ensures gaps between appointments</li>
            <li>4. Drag closers to adjust priority based on close rate</li>
          </ul>
        </div>

        {/* Add Closer Modal */}
        {showAddModal && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
            <div className="bg-white rounded-xl shadow-xl max-w-md w-full mx-4 p-6">
              <h2 className="text-xl font-semibold text-ink mb-4">
                Add Closer to Queue
              </h2>

              {availableUsers.length === 0 ? (
                <p className="text-ink mb-4">
                  All eligible users are already in the queue.
                </p>
              ) : (
                <div className="mb-6">
                  <label className="block text-sm font-medium text-ink mb-2">
                    Select User
                  </label>
                  <select
                    value={selectedUserId}
                    onChange={(e) => setSelectedUserId(e.target.value)}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-600 focus:border-brand-600 bg-white"
                  >
                    <option value="">Choose a sales rep...</option>
                    {availableUsers.map((user) => (
                      <option key={user.id} value={user.id}>
                        {user.full_name || 'Unknown'} ({user.role})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="flex justify-end gap-3">
                <button
                  onClick={() => {
                    setShowAddModal(false)
                    setSelectedUserId('')
                  }}
                  className="px-4 py-2 text-ink hover:bg-gray-100 rounded-lg font-medium"
                >
                  Cancel
                </button>
                {availableUsers.length > 0 && (
                  <button
                    onClick={handleAddCloser}
                    disabled={saving || !selectedUserId}
                    className="px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 font-medium disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
                  >
                    {saving ? 'Adding...' : 'Add to Queue'}
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
