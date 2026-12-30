'use client'

import { statusPillClass } from '@/lib/status'
import { clockWords } from '@/lib/payroll-week-schedule'
import { useState } from 'react'
import Link from 'next/link'
import { useSubPortalLanguage, LanguageToggle } from '@/lib/i18n/SubPortalLanguageContext'
import WorkOrderCompletionModal from './WorkOrderCompletionModal'

interface WorkOrder {
  id: string
  work_order_number: string
  work_order_type: string
  status: string
  priority: string
  title: string
  description: string | null
  full_address: string
  scheduled_date: string | null
  scheduled_time_start: string | null
  estimated_hours: number | null
  materials: any[] | null
  completion_notes: string | null
  sub_completion_notes: string | null
  completed_at: string | null
  job_id: string | null
  customer_name: string | null
  customer_phone: string | null
  photo_counts: { work_done: number; cleanup: number }
  /** Finished work: the server sent no address, customer, notes or description (lib/crew-link.ts crewAccessClosed). */
  finished?: boolean
}

interface SubWorkOrdersClientProps {
  workOrders: WorkOrder[]
  companyName: string
}

export default function SubWorkOrdersClient({ workOrders, companyName }: SubWorkOrdersClientProps) {
  const { t, getStatusLabel, getWorkOrderTypeLabel, getPriorityLabel } = useSubPortalLanguage()
  const [filter, setFilter] = useState<string>('all')
  const [selectedWorkOrder, setSelectedWorkOrder] = useState<WorkOrder | null>(null)
  const [showCompletionModal, setShowCompletionModal] = useState(false)

  const filteredWorkOrders = filter === 'all' 
    ? workOrders 
    : workOrders.filter(wo => wo.status === filter)

  const pendingCount = workOrders.filter(wo => ['pending', 'assigned', 'scheduled'].includes(wo.status)).length
  const inProgressCount = workOrders.filter(wo => wo.status === 'in_progress').length
  const completedCount = workOrders.filter(wo => wo.status === 'completed').length

  const priorityColors: Record<string, string> = {
    low: 'text-ink',
    normal: 'text-blue-600',
    high: 'text-orange-600',
    urgent: 'text-red-600',
  }

  const handleCompleteClick = (wo: WorkOrder) => {
    setSelectedWorkOrder(wo)
    setShowCompletionModal(true)
  }

  const handleCompletionSuccess = () => {
    setShowCompletionModal(false)
    setSelectedWorkOrder(null)
    window.location.reload()
  }

  return (
    <div className="min-h-screen bg-surface-subtle">
      {/* Header */}
      <header className="bg-white shadow-sm border-b">
        <div className="max-w-4xl mx-auto px-4 py-4">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h1 className="break-words text-xl font-bold text-ink max-sm:line-clamp-2 max-sm:text-lg">{companyName}</h1>
              <p className="text-sm text-ink">{t('subContractorPortal')}</p>
            </div>
            <div className="flex shrink-0 items-center gap-4 max-sm:gap-2">
              <LanguageToggle />
              {/* Plain link, not next/link: a prefetch of a logout URL would sign the person out. */}
              <a
                href="/api/auth/logout"
                className="inline-flex min-h-[44px] items-center text-sm text-ink hover:text-gray-900"
              >
                {t('signOut')}
              </a>
            </div>
          </div>
        </div>
      </header>

      {/* Navigation Tabs */}
      <div className="bg-white border-b">
        <div className="max-w-4xl mx-auto px-4">
          <nav className="flex gap-6">
            <Link
              href="/subs/jobs"
              className="py-3 text-sm font-medium text-ink hover:text-gray-900 border-b-2 border-transparent"
            >
              {t('jobs')}
            </Link>
            <Link
              href="/subs/work-orders"
              className="py-3 text-sm font-medium text-ink border-b-2 border-accent"
            >
              {t('workOrders')}
            </Link>
          </nav>
        </div>
      </div>

      <main className="max-w-4xl mx-auto px-4 py-4 sm:py-6">
        {/* Stats */}
        <p className="mb-3 text-base font-semibold text-ink sm:hidden">{pendingCount} {t('statusPending')} · {inProgressCount} {t('inProgress')} · {completedCount} {t('completed')}</p>
        <div className="mb-6 grid grid-cols-3 gap-4 max-sm:hidden">
          <div className="look-card rounded-card border border-surface-line bg-surface shadow-card p-4 text-center">
            <p className="text-2xl font-bold text-ink">{pendingCount}</p>
            <p className="text-sm text-ink">{t('statusPending')}</p>
          </div>
          <div className="look-card rounded-card border border-surface-line bg-surface shadow-card p-4 text-center">
            <p className="text-2xl font-bold text-ink">{inProgressCount}</p>
            <p className="text-sm text-ink">{t('inProgress')}</p>
          </div>
          <div className="look-card rounded-card border border-surface-line bg-surface shadow-card p-4 text-center">
            <p className="text-2xl font-bold text-green-600">{completedCount}</p>
            <p className="text-sm text-ink">{t('completed')}</p>
          </div>
        </div>

        {/* Filter */}
        <div className="flex gap-2 mb-4 overflow-x-auto pb-2">
          {['all', 'pending', 'assigned', 'scheduled', 'in_progress', 'completed'].map(f => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={`px-3 py-1.5 text-sm font-medium rounded-full max-sm:min-h-tap max-sm:min-w-tap max-sm:shrink-0 whitespace-nowrap ${
                filter === f
                  ? 'border border-surface-line bg-inset font-semibold text-ink'
                  : 'bg-white text-ink border hover:bg-gray-50'
              }`}
            >
              {f === 'all' ? t('all') : getStatusLabel(f)}
            </button>
          ))}
        </div>

        {/* Work Orders List */}
        <div className="space-y-3">
          {filteredWorkOrders.length === 0 ? (
            <div className="look-card rounded-card border border-surface-line bg-surface shadow-card p-8 text-center">
              <p className="text-ink">{t('noWorkOrders')}</p>
            </div>
          ) : (
            filteredWorkOrders.map(wo => {
              const canComplete = !wo.finished && ['pending', 'assigned', 'scheduled', 'in_progress'].includes(wo.status)
              const totalPhotos = wo.photo_counts.work_done + wo.photo_counts.cleanup

              return (
                <div
                  key={wo.id}
                  className="look-card rounded-card border border-surface-line bg-surface shadow-card p-4"
                >
                  <div className="flex items-start justify-between mb-2">
                    <div className="flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono text-sm text-ink">{wo.work_order_number}</span>
                        <span className={`px-2 py-0.5 text-xs font-medium rounded-full ${statusPillClass('work_order', wo.status)}`}>
                          {getStatusLabel(wo.status)}
                        </span>
                        {wo.priority !== 'normal' && (
                          <span className={`text-xs font-medium ${priorityColors[wo.priority]}`}>
                            {getPriorityLabel(wo.priority)}
                          </span>
                        )}
                      </div>
                      <p className="font-medium text-ink mt-1">{wo.finished ? 'This job is finished. Ask the office if you need something.' : wo.title}</p>
                      {wo.customer_name && (
                        <p className="text-sm text-ink">{wo.customer_name}</p>
                      )}
                    </div>
                    <span className="text-xs px-2 py-1 rounded-full bg-gray-100 text-ink">
                      {getWorkOrderTypeLabel(wo.work_order_type)}
                    </span>
                  </div>

                  {wo.full_address && (
                    <p className="text-sm text-ink mb-2">{wo.full_address}</p>
                  )}

                  {wo.description && (
                    <p className="text-sm text-ink mb-2 line-clamp-2">{wo.description}</p>
                  )}

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm mb-3">
                    {wo.scheduled_date && (
                      <span className="text-ink">
                        {new Date(wo.scheduled_date + 'T12:00:00').toLocaleDateString('en-US', {
                          weekday: 'short',
                          month: 'short',
                          day: 'numeric'
                        })}
                      </span>
                    )}
                    {wo.scheduled_time_start && (
                      <span className="text-ink">{clockWords(wo.scheduled_time_start)}</span>
                    )}
                    {wo.estimated_hours && (
                      <span className="text-ink">{Number(wo.estimated_hours) === 1 ? t('estHour') : t('estHours').replace('{hours}', String(wo.estimated_hours))}</span>
                    )}
                    {totalPhotos > 0 && (
                      <span className="text-ink flex items-center gap-1">
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                        </svg>
                        {totalPhotos} {t('photos')}
                      </span>
                    )}
                  </div>

                  {/* Action Buttons */}
                  <div className="flex gap-2">
                    {wo.full_address && (
                      <a
                        href={`https://maps.google.com/?q=${encodeURIComponent(wo.full_address)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex-1 text-center px-3 py-2 text-sm font-medium text-ink bg-gray-100 rounded-lg hover:bg-gray-200 min-h-[44px] flex items-center justify-center"
                      >
                        {t('openInMaps')} →
                      </a>
                    )}
                    {canComplete && (
                      <button
                        onClick={() => handleCompleteClick(wo)}
                        className="flex-1 px-3 py-2 text-sm font-medium text-white bg-green-700 rounded-lg hover:bg-green-800 min-h-[44px]"
                      >
                        {t('markComplete')}
                      </button>
                    )}
                  </div>

                  {/* Completion info if completed */}
                  {wo.status === 'completed' && wo.sub_completion_notes && (
                    <div className="mt-3 pt-3 border-t">
                      <p className="text-xs text-ink mb-1">{t('completionNote')}:</p>
                      <p className="text-sm text-ink">{wo.sub_completion_notes}</p>
                    </div>
                  )}
                </div>
              )
            })
          )}
        </div>
      </main>

      {/* Completion Modal */}
      {showCompletionModal && selectedWorkOrder && (
        <WorkOrderCompletionModal
          workOrder={selectedWorkOrder}
          onClose={() => {
            setShowCompletionModal(false)
            setSelectedWorkOrder(null)
          }}
          onSuccess={handleCompletionSuccess}
        />
      )}
    </div>
  )
}
