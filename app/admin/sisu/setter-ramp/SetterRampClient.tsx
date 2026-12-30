'use client'

import { LoadFailed } from '@/components/ui/empty-state'
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { buttonVariants } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/field'

type EnrollmentStatus = 'active' | 'cancelled'

type EnrollmentUser = {
  full_name: string | null
  role: string | null
}

type WeeklyStatus = {
  id: string
  week_number: number
  week_starts_at: string
  week_ends_at: string
  doors_knocked: number
  appointments_set: number
  rolling_avg_appointments: number | null
  gate_passed: boolean
  gate_passed_at: string | null
  commission_total: number | null
  floor_amount: number | null
  payout_source: 'floor' | 'commission' | null
  payroll_period_id: string | null
  bonus_registered: boolean
}

type Enrollment = {
  id: string
  org_id: string
  user_id: string
  enrolled_by: string | null
  start_date: string
  status: EnrollmentStatus
  notes: string | null
  created_at: string
  updated_at: string
  users: EnrollmentUser | EnrollmentUser[] | null
  weekly_status: WeeklyStatus[]
}

type OrgUser = {
  id: string
  full_name: string | null
  role: string | null
}

const ELIGIBLE_ROLES = new Set(['setter', 'canvasser', 'field_marketer'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isOrgUser(value: unknown): value is OrgUser {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    (typeof value.full_name === 'string' || value.full_name === null) &&
    (typeof value.role === 'string' || value.role === null)
  )
}

function getEnrollmentUser(enrollment: Enrollment): EnrollmentUser | null {
  if (Array.isArray(enrollment.users)) return enrollment.users[0] ?? null
  return enrollment.users
}

function displayRole(role: string | null): string {
  if (!role) return 'Unassigned'
  return role.replace(/_/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())
}

function formatDate(dateString: string): string {
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).format(
    new Date(`${dateString}T12:00:00`)
  )
}

function formatDateTime(dateString: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(dateString))
}

function weekLabel(weekNumber: number): string {
  if (weekNumber === 1) return 'Week 1 · 200 doors'
  if (weekNumber === 2) return 'Week 2 · 400 doors + 4 appts'
  return `Week ${weekNumber} · rolling avg`
}

function gateChip(week: WeeklyStatus) {
  if (week.gate_passed) return <Badge tone="success">Gate passed</Badge>
  if (Date.now() >= new Date(week.week_ends_at).getTime()) return <Badge tone="danger">Missed</Badge>
  return <Badge tone="warning">In progress</Badge>
}

function payoutChip(week: WeeklyStatus) {
  if (!week.payout_source) {
    return <span className="text-ui-sm text-ink">Awaiting payroll lock</span>
  }
  if (week.payout_source === 'floor') {
    return (
      <div className="text-ui-sm">
        <p className="font-semibold text-ink">Floor paid: ${week.floor_amount}</p>
        <p className="text-ink">Commission was ${week.commission_total}</p>
      </div>
    )
  }
  return (
    <div className="text-ui-sm">
      <p className="font-semibold text-green-800">Commission paid: ${week.commission_total}</p>
      <p className="text-ink">Beat the ${week.floor_amount} floor</p>
    </div>
  )
}

export default function SetterRampClient({
  weeklyFloorAmount,
  commissionRate,
  week3AvgTarget,
  avgWindowWeeks,
}: {
  weeklyFloorAmount: number
  commissionRate: number
  week3AvgTarget: number
  avgWindowWeeks: number
}) {
  const [enrollments, setEnrollments] = useState<Enrollment[]>([])
  const [users, setUsers] = useState<OrgUser[]>([])
  const [loading, setLoading] = useState(true)
  const [usersLoading, setUsersLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [modalOpen, setModalOpen] = useState(false)
  const [enrollError, setEnrollError] = useState<string | null>(null)
  const [selectedUserId, setSelectedUserId] = useState('')
  const [startDate, setStartDate] = useState('')
  const [saving, setSaving] = useState(false)
  const [actionId, setActionId] = useState<string | null>(null)
  const [expandedId, setExpandedId] = useState<string | null>(null)

  const activeEnrollmentUserIds = useMemo(
    () => new Set(enrollments.filter((e) => e.status === 'active').map((e) => e.user_id)),
    [enrollments]
  )

  const eligibleUsers = useMemo(
    () => users.filter((user) => user.role !== null && ELIGIBLE_ROLES.has(user.role) && !activeEnrollmentUserIds.has(user.id)),
    [users, activeEnrollmentUserIds]
  )

  const [loadFailed, setLoadFailed] = useState(false)
  const loadEnrollments = useCallback(async () => {
    setLoading(true)
    setLoadFailed(false)
    setError(null)
    try {
      const response = await fetch('/api/admin/setter-ramp')
      if (!response.ok) {
        const payload: unknown = await response.json().catch(() => null)
        const msg = isRecord(payload) && typeof payload.error === 'string' ? payload.error : 'Unable to load enrollments'
        throw new Error(msg)
      }
      const payload: unknown = await response.json()
      if (!isRecord(payload) || !Array.isArray(payload.enrollments)) {
        throw new Error('Unexpected enrollment response')
      }
      setEnrollments(payload.enrollments as Enrollment[])
    } catch (err) {
      setLoadFailed(true)
    } finally {
      setLoading(false)
    }
  }, [])

  const loadUsers = useCallback(async () => {
    setUsersLoading(true)
    try {
      const response = await fetch('/api/admin/incentives')
      if (!response.ok) throw new Error('Unable to load users')
      const payload: unknown = await response.json()
      if (!isRecord(payload) || !Array.isArray(payload.users)) throw new Error('Unexpected users response')
      setUsers(payload.users.filter(isOrgUser))
    } catch {
      setUsers([])
    } finally {
      setUsersLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadEnrollments()
    void loadUsers()
  }, [loadEnrollments, loadUsers])

  async function handleEnroll() {
    if (!selectedUserId || !startDate) return
    setSaving(true)
    setEnrollError(null)
    try {
      const response = await fetch('/api/admin/setter-ramp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: selectedUserId, start_date: startDate }),
      })
      if (!response.ok) {
        const payload: unknown = await response.json().catch(() => null)
        const msg = isRecord(payload) && typeof payload.error === 'string' ? payload.error : 'Unable to enroll rep'
        throw new Error(msg)
      }
      await loadEnrollments()
      setModalOpen(false)
      setSelectedUserId('')
      setStartDate('')
    } catch (err) {
      setEnrollError(err instanceof Error ? err.message : 'Unable to enroll rep')
    } finally {
      setSaving(false)
    }
  }

  async function handleCancel(id: string) {
    setActionId(id)
    setError(null)
    try {
      const response = await fetch('/api/admin/setter-ramp', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, status: 'cancelled' }),
      })
      if (!response.ok) {
        const payload: unknown = await response.json().catch(() => null)
        const msg = isRecord(payload) && typeof payload.error === 'string' ? payload.error : 'Unable to cancel enrollment'
        throw new Error(msg)
      }
      await loadEnrollments()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to cancel enrollment')
    } finally {
      setActionId(null)
    }
  }

  return (
    <div className="space-y-6 text-ink">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="look-card-title text-xl font-semibold text-ink">
            Setter Ramp{' '}
            <span>
              ${weeklyFloorAmount}/wk or {commissionRate}%
            </span>
          </h2>
          <p className="mt-2 max-w-2xl text-ui-sm text-ink">
            Week 1: 200 doors. Week 2: 400 doors + 4 appointments. Week 3+: {week3AvgTarget}/week appointments on
            a trailing {avgWindowWeeks}-week average. Passing the current week&apos;s gate makes the ${weeklyFloorAmount}{' '}
            floor available that payroll week; missing it falls back to {commissionRate}% commission only.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setError(null)
            setEnrollError(null)
            setModalOpen(true)
          }}
          className={buttonVariants({ variant: 'primary', className: 'shrink-0' })}
          disabled={usersLoading}
        >
          Enroll Rep
        </button>
      </div>

      {error && (
        <div className="rounded-ui border border-red-200 bg-red-50 px-4 py-3 text-ui-sm text-red-800">{error}</div>
      )}

      {loadFailed ? (
        <LoadFailed what="setter ramp" onRetry={() => void loadEnrollments()} />
      ) : (
      <div className="look-card rounded-card border border-surface-line bg-surface shadow-card">
        <div className="overflow-x-auto rounded-card">
          <table className="min-w-[900px] w-full divide-y divide-surface-line">
            <thead>
              <tr>
                <th className="px-4 py-3 text-left text-ui-sm font-semibold text-ink">Rep</th>
                <th className="px-4 py-3 text-left text-ui-sm font-semibold text-ink">Role</th>
                <th className="px-4 py-3 text-left text-ui-sm font-semibold text-ink">Start date</th>
                <th className="px-4 py-3 text-left text-ui-sm font-semibold text-ink">Weeks tracked</th>
                <th className="px-4 py-3 text-left text-ui-sm font-semibold text-ink">Current gate</th>
                <th className="px-4 py-3 text-left text-ui-sm font-semibold text-ink">Status</th>
                <th className="px-4 py-3 text-left text-ui-sm font-semibold text-ink">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-surface-line">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-ui-sm text-ink">
                    Loading enrollments...
                  </td>
                </tr>
              ) : enrollments.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-ui-sm text-ink">
                    No setter ramp enrollments yet.
                  </td>
                </tr>
              ) : (
                enrollments.map((enrollment) => {
                  const user = getEnrollmentUser(enrollment)
                  const weeks = [...enrollment.weekly_status].sort((a, b) => a.week_number - b.week_number)
                  const latestWeek = weeks[weeks.length - 1] ?? null
                  const isExpanded = expandedId === enrollment.id
                  const isCancelled = enrollment.status === 'cancelled'

                  return (
                    <Fragment key={enrollment.id}>
                      <tr
                        className={`cursor-pointer align-top transition hover:bg-inset ${isCancelled ? 'bg-inset' : ''}`}
                        onClick={() => setExpandedId(isExpanded ? null : enrollment.id)}
                      >
                        <td className="px-4 py-4 text-ui-sm font-semibold text-ink">{user?.full_name ?? 'Unknown rep'}</td>
                        <td className="px-4 py-4 text-ui-sm text-ink">{displayRole(user?.role ?? null)}</td>
                        <td className="px-4 py-4 text-ui-sm text-ink">{formatDate(enrollment.start_date)}</td>
                        <td className="px-4 py-4 text-ui-sm text-ink">{weeks.length}</td>
                        <td className="px-4 py-4">
                          {latestWeek ? (
                            <div className="space-y-1">
                              <p className="text-ui-sm font-medium text-ink">{weekLabel(latestWeek.week_number)}</p>
                              {gateChip(latestWeek)}
                            </div>
                          ) : (
                            <span className="text-ui-sm text-ink">Not started</span>
                          )}
                        </td>
                        <td className="px-4 py-4">
                          <span
                            className={`inline-flex rounded-ui border px-2.5 py-1 text-ui-sm font-semibold capitalize ${
                              enrollment.status === 'active'
                                ? 'border-green-200 bg-green-50 text-green-800'
                                : 'border-surface-line bg-inset text-ink'
                            }`}
                          >
                            {enrollment.status}
                          </span>
                        </td>
                        <td className="px-4 py-4">
                          {enrollment.status === 'active' ? (
                            <button
                              type="button"
                              onClick={(event) => {
                                event.stopPropagation()
                                void handleCancel(enrollment.id)
                              }}
                              disabled={actionId === enrollment.id}
                              className={buttonVariants({ variant: 'secondary', size: 'sm' })}
                            >
                              {actionId === enrollment.id ? 'Cancelling...' : 'Cancel'}
                            </button>
                          ) : (
                            <span className="text-ui-sm text-ink">No actions</span>
                          )}
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr>
                          <td colSpan={7} className="bg-inset px-4 py-4">
                            {weeks.length === 0 ? (
                              <p className="text-ui-sm text-ink">No weeks tracked yet.</p>
                            ) : (
                              <div className="space-y-2">
                                {weeks.map((week) => (
                                  <div
                                    key={week.id}
                                    className="grid grid-cols-1 gap-3 rounded-ui border border-surface-line bg-surface p-3 sm:grid-cols-5"
                                  >
                                    <div>
                                      <p className="text-ui-sm font-semibold text-ink">{weekLabel(week.week_number)}</p>
                                      <p className="text-ui-sm text-ink">
                                        {formatDateTime(week.week_starts_at)} to{' '}
                                        {formatDateTime(new Date(new Date(week.week_ends_at).getTime() - 1).toISOString())} ET
                                      </p>
                                    </div>
                                    <div className="text-ui-sm text-ink">
                                      <p className="text-ink">Doors</p>
                                      <p className="font-bold text-ink">{week.doors_knocked}</p>
                                    </div>
                                    <div className="text-ui-sm text-ink">
                                      <p className="text-ink">Appointments</p>
                                      <p className="font-bold text-ink">
                                        {week.appointments_set}
                                        {week.rolling_avg_appointments != null && (
                                          <span className="ml-1 font-medium text-ink">
                                            (avg {week.rolling_avg_appointments})
                                          </span>
                                        )}
                                      </p>
                                    </div>
                                    <div>{gateChip(week)}</div>
                                    <div>{payoutChip(week)}</div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
      )}

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4">
          <div className="w-full max-w-lg rounded-card border border-surface-line bg-surface p-6 text-ink shadow-card">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-xl font-semibold text-ink">Enroll Rep</h2>
                <p className="mt-1 text-ui-sm text-ink">Choose a rep and their first day. Week 1 starts the following Sunday.</p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className={buttonVariants({ variant: 'ghost', size: 'sm' })}
              >
                Close
              </button>
            </div>

            {enrollError && (
              <div className="mt-4 rounded-ui border border-red-200 bg-red-50 px-4 py-3 text-ui-sm text-red-800">
                {enrollError}
              </div>
            )}

            <div className="mt-6 space-y-4">
              <label className="block">
                <span className="text-ui-sm font-semibold text-ink">Rep</span>
                <Select
                  value={selectedUserId}
                  onChange={(event) => setSelectedUserId(event.target.value)}
                  className="mt-2"
                >
                  <option value="" disabled>
                    Select a rep
                  </option>
                  {eligibleUsers.map((user) => (
                    <option key={user.id} value={user.id}>
                      {user.full_name ?? 'Unnamed rep'} - {displayRole(user.role)}
                    </option>
                  ))}
                </Select>
              </label>

              <label className="block">
                <span className="text-ui-sm font-semibold text-ink">Start date</span>
                <Input
                  type="date"
                  value={startDate}
                  onChange={(event) => setStartDate(event.target.value)}
                  className="mt-2"
                />
              </label>
            </div>

            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className={buttonVariants({ variant: 'secondary' })}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleEnroll()}
                disabled={saving || !selectedUserId || !startDate}
                className={buttonVariants({ variant: 'primary' })}
              >
                {saving ? 'Enrolling...' : 'Enroll'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
