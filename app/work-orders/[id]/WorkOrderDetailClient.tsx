'use client'

import { statusPillClass } from '@/lib/status'
import { useSubWords } from '@/hooks/useSubWords'
import BackLink from '@/components/BackLink'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import Nav from '@/components/Nav'
import Link from 'next/link'
import PhoneLink from '@/components/PhoneLink'
import { useOrgTimeZone } from '@/hooks/useOrgFeatures'
import { formatDateTimeYear, formatDateWeekday } from '@/lib/format'
import { toast } from '@/components/ui/toast'

interface WorkOrder {
  id: string
  work_order_number: string
  work_order_type: string
  status: string
  priority: string
  title: string
  description: string | null
  scope_of_work: string | null
  address: string | null
  city: string | null
  state: string | null
  zip: string | null
  scheduled_date: string | null
  scheduled_time_start: string | null
  estimated_hours: number | null
  materials: any[]
  completed_at: string | null
  completion_notes: string | null
  created_at: string
  /** Set when this work order is one crew (trade) of a production job. */
  trade?: string | null
  job_id?: string | null
  projects?: { id: string; address_text: string } | null
  customers?: { id: string; name: string; phone: string } | null
  assigned_user?: { id: string; full_name: string; email: string } | null
  assigned_sub?: { id: string; company_name: string; contact_name: string; phone: string } | null
  created_by_user?: { full_name: string } | null
}

interface Comment {
  id: string
  comment: string
  is_internal: boolean
  created_at: string
  user?: { full_name: string } | null
  sub?: { company_name: string } | null
}

interface StatusHistory {
  id: string
  old_status: string | null
  new_status: string
  created_at: string
  changed_by_user?: { full_name: string } | null
}

const priorityLabels: Record<string, { label: string; color: string }> = {
  low: { label: 'Low', color: 'text-ink' },
  normal: { label: 'Normal', color: 'text-ink' },
  high: { label: 'High', color: 'text-red-800' },
  urgent: { label: 'Urgent', color: 'text-red-800' },
}

const typeLabels: Record<string, string> = {
  go_back: 'Return visit',
  repair: 'Repair',
  warranty: 'Warranty',
  punch_list: 'Punch List',
  inspection: 'Inspection',
  install: 'Install',
  service_call: 'Service Call',
}

/** "in_progress" as people read it: "In progress". */
const statusWords = (s: string) => (s.charAt(0).toUpperCase() + s.slice(1)).replace(/_/g, ' ')

interface WorkOrderDetailClientProps {
  initialWorkOrder: WorkOrder
  initialComments: Comment[]
  initialStatusHistory: StatusHistory[]
  userRole: string
}

export default function WorkOrderDetailClient({
  initialWorkOrder,
  initialComments,
  initialStatusHistory,
}: WorkOrderDetailClientProps) {
  const w = useSubWords()
  const router = useRouter()
  const timeZone = useOrgTimeZone()
  const [workOrder, setWorkOrder] = useState<WorkOrder>(initialWorkOrder)
  const [comments, setComments] = useState<Comment[]>(initialComments)
  const [statusHistory, setStatusHistory] = useState<StatusHistory[]>(initialStatusHistory)
  const [newComment, setNewComment] = useState('')
  const [isInternal, setIsInternal] = useState(false)
  const [saving, setSaving] = useState(false)

  // Both actions run on the server (PATCH /api/work-orders/[id], POST /api/work-orders/[id]/comments): job-board gate,
  // this company's work order only. The browser holds no database session.
  const updateStatus = async (newStatus: string) => {
    if (saving) return
    setSaving(true)
    try {
      const res = await fetch(`/api/work-orders/${workOrder.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus, expected: workOrder.status }),
      })
      const body = (await res.json().catch(() => ({}))) as { status?: string; history?: StatusHistory[]; error?: string }
      if (!res.ok) {
        toast.error(body.error || 'Could not change this work order.')
        if (res.status === 409) router.refresh()
        return
      }
      setWorkOrder((prev) => ({ ...prev, status: body.status ?? newStatus }))
      if (Array.isArray(body.history)) setStatusHistory(body.history)
    } catch {
      toast.error('Could not change this work order. Check your connection and try again.')
    } finally {
      setSaving(false)
    }
  }

  const addComment = async () => {
    if (!newComment.trim() || saving) return
    setSaving(true)
    try {
      const res = await fetch(`/api/work-orders/${workOrder.id}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ comment: newComment, is_internal: isInternal }),
      })
      const body = (await res.json().catch(() => ({}))) as { comment?: Comment; error?: string }
      if (!res.ok || !body.comment) {
        toast.error(body.error || 'Could not save the comment.')
        return
      }
      setComments((prev) => [...prev, body.comment as Comment])
      setNewComment('')
      setIsInternal(false)
    } catch {
      toast.error('Could not save the comment. Check your connection and try again.')
    } finally {
      setSaving(false)
    }
  }

  const priority = priorityLabels[workOrder.priority] || priorityLabels.normal

  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      
      <div className="max-w-6xl mx-auto px-4 py-8">
        <div className="mb-6">
          <BackLink href="/work-orders" label="Work Orders" />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 lg:space-y-6 max-lg:contents">
            <div className="look-card rounded-card border border-surface-line bg-surface shadow-card p-6">
              <div className="flex items-start justify-between mb-4">
                <div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-2">
                    <span className="text-sm font-mono text-ink">{workOrder.work_order_number}</span>
                    <span className={`px-2 py-1 text-xs font-medium rounded-full ${statusPillClass('work_order', workOrder.status)}`}>
                      {statusWords(workOrder.status)}
                    </span>
                    <span className={`text-sm font-medium ${priority.color}`}>
                      {priority.label} priority
                    </span>
                  </div>
                  <h1 className="look-h1 text-ui-title text-ink">{workOrder.title}</h1>
                  <p className="text-ink mt-1">
                    {typeLabels[workOrder.work_order_type] || workOrder.work_order_type}
                  </p>
                  <p className="mt-1 font-semibold text-ink">
                    {workOrder.scheduled_date ? formatDateWeekday(workOrder.scheduled_date) : 'Not scheduled'}
                    {' · '}
                    {workOrder.assigned_user?.full_name ?? workOrder.assigned_sub?.company_name ?? 'Unassigned'}
                  </p>
                </div>
              </div>

              {workOrder.trade && workOrder.job_id ? (
                /* A job's crew is scheduled, completed and removed on the job page, where
                   its calendar invite, photo link and the job's own status stay in sync.
                   Changing its status here would skip all three. */
                <div className="pt-4 border-t">
                  <Link
                    href={`/ops/jobs/${workOrder.job_id}#job-trades`}
                    className="inline-flex min-h-[44px] items-center rounded-lg bg-brand-700 px-4 text-sm font-medium text-white hover:bg-brand-800"
                  >
                    Manage this crew on the job →
                  </Link>
                </div>
              ) : (
              <div className="flex flex-wrap gap-2 pt-4 border-t">
                {workOrder.status === 'pending' && (
                  <button
                    onClick={() => updateStatus('in_progress')}
                    disabled={saving}
                    className="min-h-tap rounded-ui bg-brand-700 px-4 text-ui-sm font-semibold text-white hover:bg-brand-800"
                  >
                    Start Work
                  </button>
                )}
                {workOrder.status === 'assigned' && (
                  <button
                    onClick={() => updateStatus('in_progress')}
                    disabled={saving}
                    className="min-h-tap rounded-ui bg-brand-700 px-4 text-ui-sm font-semibold text-white hover:bg-brand-800"
                  >
                    Start Work
                  </button>
                )}
                {workOrder.status === 'in_progress' && (
                  <button
                    onClick={() => updateStatus('completed')}
                    disabled={saving}
                    className="min-h-tap rounded-ui bg-green-700 px-4 text-ui-sm font-semibold text-white hover:bg-green-800"
                  >
                    Mark Complete
                  </button>
                )}
                {workOrder.status !== 'completed' && workOrder.status !== 'cancelled' && (
                  <>
                    <button
                      onClick={() => updateStatus('on_hold')}
                      disabled={saving}
                      className="min-h-tap rounded-ui border border-surface-line bg-surface px-4 text-ui-sm font-semibold text-ink hover:bg-inset"
                    >
                      Put On Hold
                    </button>
                    <button
                      onClick={() => updateStatus('cancelled')}
                      disabled={saving}
                      className="min-h-tap rounded-ui border border-red-300 bg-surface px-4 text-ui-sm font-semibold text-red-700 hover:bg-red-50"
                    >
                      Cancel work order
                    </button>
                  </>
                )}
              </div>
              )}
            </div>

            {workOrder.description && (
              <div className="look-card rounded-card border border-surface-line bg-surface shadow-card p-6">
                <h2 className="look-card-title text-xl font-semibold text-ink mb-3">What&apos;s wrong</h2>
                <p className="text-ink whitespace-pre-wrap">{workOrder.description}</p>
              </div>
            )}

            {workOrder.scope_of_work && (
              <div className="look-card rounded-card border border-surface-line bg-surface shadow-card p-6">
                <h2 className="look-card-title text-xl font-semibold text-ink mb-3">Work to do</h2>
                <p className="text-ink whitespace-pre-wrap">{workOrder.scope_of_work}</p>
              </div>
            )}

            {workOrder.materials && workOrder.materials.length > 0 && (
              <div className="look-card rounded-card border border-surface-line bg-surface shadow-card p-6">
                <h2 className="look-card-title text-xl font-semibold text-ink mb-3">Materials Needed</h2>
                <table className="w-full">
                  <thead className="border-b border-surface-line">
                    <tr>
                      <th className="px-4 py-2 text-left text-sm font-medium text-ink">Material</th>
                      <th className="px-4 py-2 text-left text-sm font-medium text-ink">Quantity</th>
                      <th className="px-4 py-2 text-left text-sm font-medium text-ink">Unit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {workOrder.materials.map((m: any, idx: number) => (
                      <tr key={idx}>
                        <td className="px-4 py-2 text-ink">{m.name}</td>
                        <td className="px-4 py-2 text-ink">{m.quantity}</td>
                        <td className="px-4 py-2 text-ink">{m.unit}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="look-card rounded-card border border-surface-line bg-surface shadow-card p-6 max-lg:order-2">
              <h2 className="look-card-title text-xl font-semibold text-ink mb-4">Comments and activity</h2>
              
              <div className="mb-6">
                <textarea
                  value={newComment}
                  onChange={(e) => setNewComment(e.target.value)}
                  rows={3}
                  className="min-h-tap w-full rounded-ui border border-surface-line bg-surface px-3 py-2 text-ui-base text-ink"
                  placeholder="Add a comment..."
                />
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <label className="flex min-h-tap items-center gap-2 text-ui-sm text-ink">
                    <input
                      type="checkbox"
                      checked={isInternal}
                      onChange={(e) => setIsInternal(e.target.checked)}
                    />
                    Internal note (not visible to sub-contractors)
                  </label>
                  <button
                    onClick={addComment}
                    disabled={saving || !newComment.trim()}
                    className="min-h-tap rounded-ui bg-brand-700 px-4 text-ui-sm font-semibold text-white hover:bg-brand-800 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
                  >
                    Add Comment
                  </button>
                </div>
              </div>

              <div className="space-y-4">
                {comments.length === 0 ? (
                  <p className="text-ink text-sm">No comments yet</p>
                ) : (
                  comments.map((comment) => (
                    <div
                      key={comment.id}
                      className={`p-4 rounded-lg ${comment.is_internal ? 'bg-yellow-50 border border-yellow-200' : 'bg-gray-50'}`}
                    >
                      <div className="flex items-center justify-between mb-2">
                        <span className="font-medium text-ink">
                          {comment.user?.full_name || comment.sub?.company_name || 'Unknown'}
                        </span>
                        <div className="flex items-center gap-2">
                          {comment.is_internal && (
                            <span className="text-xs bg-yellow-200 text-yellow-800 px-2 py-0.5 rounded">
                              Internal
                            </span>
                          )}
                          <span className="text-sm text-ink">
                            {formatDateTimeYear(comment.created_at, timeZone)}
                          </span>
                        </div>
                      </div>
                      <p className="text-ink">{comment.comment}</p>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          <div className="space-y-6 max-lg:order-1">
            <div className="look-card rounded-card border border-surface-line bg-surface shadow-card p-6">
              <h2 className="look-card-title text-xl font-semibold text-ink mb-4">Location</h2>
              {workOrder.customers && (
                <div className="mb-3">
                  <div className="text-sm text-ink">Customer</div>
                  <Link
                    href={`/customers/${workOrder.customers.id}`}
                    className="inline-flex min-h-tap items-center font-semibold text-brand-800 underline"
                  >
                    {workOrder.customers.name}
                  </Link>
                  {workOrder.customers.phone && (
                    <div className="text-sm text-ink"><PhoneLink value={workOrder.customers.phone} /></div>
                  )}
                </div>
              )}
              {workOrder.address && (
                <div className="mb-3">
                  <div className="text-sm text-ink">Address</div>
                  <div className="text-ink">
                    {workOrder.address}<br />
                    {workOrder.city}, {workOrder.state} {workOrder.zip}
                  </div>
                </div>
              )}
              {workOrder.projects && (
                <div>
                  <div className="text-sm text-ink">Related Project</div>
                  <Link
                    href={`/projects/${workOrder.projects.id}`}
                    className="inline-flex min-h-tap items-center text-ui-sm font-semibold text-brand-800 underline"
                  >
                    View Project →
                  </Link>
                </div>
              )}
            </div>

            <div className="look-card rounded-card border border-surface-line bg-surface shadow-card p-6">
              <h2 className="look-card-title text-xl font-semibold text-ink mb-4">Assignment</h2>
              {workOrder.assigned_user ? (
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 bg-brand-100 rounded-full flex items-center justify-center">
                    <span className="text-brand-700 font-medium">
                      {workOrder.assigned_user.full_name?.charAt(0) || '?'}
                    </span>
                  </div>
                  <div>
                    <div className="font-medium text-ink">{workOrder.assigned_user.full_name}</div>
                    <div className="text-sm text-ink">In-House</div>
                  </div>
                </div>
              ) : workOrder.assigned_sub ? (
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 bg-inset rounded-full flex items-center justify-center">
                    <span className="text-ink font-medium">S</span>
                  </div>
                  <div>
                    <div className="font-medium text-ink">{workOrder.assigned_sub.company_name}</div>
                    <div className="text-sm text-ink">{w('Sub-Contractor', 'one')}</div>
                    {workOrder.assigned_sub.phone && (
                      <div className="text-sm text-ink"><PhoneLink value={workOrder.assigned_sub.phone} /></div>
                    )}
                  </div>
                </div>
              ) : (
                <p className="text-ink">Unassigned</p>
              )}
            </div>

            <div className="look-card rounded-card border border-surface-line bg-surface shadow-card p-6">
              <h2 className="look-card-title text-xl font-semibold text-ink mb-4">Schedule</h2>
              {workOrder.scheduled_date ? (
                <div>
                  <div className="text-lg font-medium text-ink">
                    {new Date(workOrder.scheduled_date + 'T12:00:00').toLocaleDateString('en-US', {
                      weekday: 'long',
                      year: 'numeric',
                      month: 'long',
                      day: 'numeric',
                      timeZone: 'America/New_York',
                    })}
                  </div>
                  {workOrder.estimated_hours && (
                    <div className="text-sm text-ink mt-1">
                      About {workOrder.estimated_hours} {Number(workOrder.estimated_hours) === 1 ? 'hour' : 'hours'}
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-ink">Not scheduled</p>
              )}
            </div>

            <div className="look-card rounded-card border border-surface-line bg-surface shadow-card p-6">
              <h2 className="look-card-title text-xl font-semibold text-ink mb-4">Status History</h2>
              <div className="space-y-3">
                {statusHistory.map((entry) => (
                  <div key={entry.id} className="flex items-start gap-3">
                    <div className="w-2 h-2 bg-gray-400 rounded-full mt-2" />
                    <div>
                      <div className="text-sm text-ink">
                        {entry.old_status ? (
                          <>
                            <span>{statusWords(entry.old_status)}</span>
                            {' to '}
                          </>
                        ) : null}
                        <span className="font-medium">{statusWords(entry.new_status)}</span>
                      </div>
                      <div className="text-sm text-ink">
                        {formatDateTimeYear(entry.created_at, timeZone)}
                      </div>
                    </div>
                  </div>
                ))}
                <div className="flex items-start gap-3">
                  <div className="w-2 h-2 bg-green-500 rounded-full mt-2" />
                  <div>
                    <div className="text-sm text-ink">Created</div>
                    <div className="text-sm text-ink">
                      {formatDateTimeYear(workOrder.created_at, timeZone)}
                      {workOrder.created_by_user && ` by ${workOrder.created_by_user.full_name}`}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
