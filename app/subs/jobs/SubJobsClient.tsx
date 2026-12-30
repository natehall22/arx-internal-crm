'use client'

import { statusPillClass } from '@/lib/status'
import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { useSubPortalLanguage, LanguageToggle } from '@/lib/i18n/SubPortalLanguageContext'

interface SubJob {
  id: string
  job_number: string
  job_type: string
  status: string
  address_text: string
  scheduled_date: string | null
  scheduled_time_start: string | null
  estimated_duration_hours: number | null
  customer_name: string | null
  customer_phone: string | null
  scope_of_work: string | null
  product_summary: string | null
}

interface SubJobsClientProps {
  jobs: SubJob[]
  companyName: string
  /** The read failed: say so, never "no jobs". */
  failed?: boolean
}

export default function SubJobsClient({ jobs, companyName, failed = false }: SubJobsClientProps) {
  const router = useRouter()
  const { t, getStatusLabel } = useSubPortalLanguage()
  const [filter, setFilter] = useState<string>('all')

  const filteredJobs = filter === 'all' 
    ? jobs 
    : jobs.filter(j => j.status === filter)

  const upcomingJobs = jobs.filter(j => j.status === 'scheduled')
  const inProgressJobs = jobs.filter(j => j.status === 'in_progress')
  const completedJobs = jobs.filter(j => j.status === 'complete')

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
              className="py-3 text-sm font-medium text-ink border-b-2 border-accent"
            >
              {t('jobs')}
            </Link>
            <Link
              href="/subs/work-orders"
              className="py-3 text-sm font-medium text-ink hover:text-gray-900 border-b-2 border-transparent"
            >
              {t('workOrders')}
            </Link>
          </nav>
        </div>
      </div>

      <main className="max-w-4xl mx-auto px-4 py-4 sm:py-6">
        {/* Stats */}
        <p className="mb-3 text-base font-semibold text-ink sm:hidden">{upcomingJobs.length} {t('upcoming')} · {inProgressJobs.length} {t('inProgress')} · {completedJobs.length} {t('completed')}</p>
        <div className="mb-6 grid grid-cols-3 gap-4 max-sm:hidden">
          <div className="look-card rounded-card border border-surface-line bg-surface shadow-card p-4 text-center">
            <p className="text-2xl font-bold text-ink">{upcomingJobs.length}</p>
            <p className="text-sm text-ink">{t('upcoming')}</p>
          </div>
          <div className="look-card rounded-card border border-surface-line bg-surface shadow-card p-4 text-center">
            <p className="text-2xl font-bold text-ink">{inProgressJobs.length}</p>
            <p className="text-sm text-ink">{t('inProgress')}</p>
          </div>
          <div className="look-card rounded-card border border-surface-line bg-surface shadow-card p-4 text-center">
            <p className="text-2xl font-bold text-green-600">{completedJobs.length}</p>
            <p className="text-sm text-ink">{t('completed')}</p>
          </div>
        </div>

        {/* Filter */}
        <div className="mb-4 flex gap-2 max-sm:overflow-x-auto max-sm:pb-1">
          {['all', 'scheduled', 'in_progress', 'complete'].map(f => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={`px-3 py-1.5 text-sm font-medium rounded-full max-sm:min-h-tap max-sm:min-w-tap max-sm:shrink-0 ${
                filter === f
                  ? 'border border-surface-line bg-inset font-semibold text-ink'
                  : 'bg-white text-ink border hover:bg-gray-50'
              }`}
            >
              {f === 'all' ? t('all') : getStatusLabel(f)}
            </button>
          ))}
        </div>

        {/* Jobs List */}
        <div className="space-y-3">
          {failed ? (
            <div role="alert">
              <EmptyState title={t('couldNotLoadJobs')} action={<Button variant="secondary" onClick={() => router.refresh()}>{t('tryAgain')}</Button>} />
            </div>
          ) : filteredJobs.length === 0 ? (
            <div className="look-card rounded-card border border-surface-line bg-surface shadow-card p-8 text-center">
              <p className="text-ink">{t('noJobs')}</p>
            </div>
          ) : (
            filteredJobs.map(job => {
              return (
                <Link
                  key={job.id}
                  href={`/subs/jobs/${job.id}`}
                  className="block look-card rounded-card border border-surface-line bg-surface shadow-card p-4 hover:shadow-md transition-shadow"
                >
                  <div className="flex items-start justify-between mb-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-sm text-ink">{job.job_number}</span>
                        <span className={`px-2 py-0.5 text-xs font-medium rounded-full ${statusPillClass('job', job.status)}`}>
                          {getStatusLabel(job.status)}
                        </span>
                      </div>
                      <p className="font-medium text-ink mt-1">{job.customer_name || t('customer')}</p>
                    </div>
                    <span className={`text-xs px-2 py-1 rounded-full ${
                      job.job_type === 'roofing' ? 'bg-blue-100 text-blue-700' :
                      job.job_type === 'siding' ? 'bg-green-100 text-green-700' :
                      'bg-gray-100 text-ink'
                    }`}>
                      {job.job_type}
                    </span>
                  </div>

                  <p className="text-sm text-ink mb-2">{job.address_text}</p>

                  {job.scheduled_date && (
                    <div className="flex items-center gap-4 text-sm">
                      <span className="text-ink">
                        {new Date(job.scheduled_date + 'T12:00:00').toLocaleDateString('en-US', {
                          weekday: 'short',
                          month: 'short',
                          day: 'numeric'
                        })}
                      </span>
                      {job.scheduled_time_start && (
                        <span className="text-ink">{job.scheduled_time_start}</span>
                      )}
                      {job.estimated_duration_hours && (
                        <span className="text-ink">{job.estimated_duration_hours}h</span>
                      )}
                    </div>
                  )}

                  {job.product_summary && (
                    <p className="text-xs text-ink mt-2 truncate">{job.product_summary}</p>
                  )}
                </Link>
              )
            })
          )}
        </div>
      </main>
    </div>
  )
}
