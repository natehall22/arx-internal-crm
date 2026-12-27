'use client'

import { statusPillClass } from '@/lib/status'
import { useState } from 'react'
import Link from 'next/link'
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
}

export default function SubJobsClient({ jobs, companyName }: SubJobsClientProps) {
  const { t, getStatusLabel } = useSubPortalLanguage()
  const [filter, setFilter] = useState<string>('all')

  const filteredJobs = filter === 'all' 
    ? jobs 
    : jobs.filter(j => j.status === filter)

  const upcomingJobs = jobs.filter(j => j.status === 'scheduled')
  const inProgressJobs = jobs.filter(j => j.status === 'in_progress')
  const completedJobs = jobs.filter(j => j.status === 'complete')

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Header */}
      <header className="bg-white shadow-sm border-b">
        <div className="max-w-4xl mx-auto px-4 py-4">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h1 className="break-words text-xl font-bold text-gray-900 max-sm:line-clamp-2 max-sm:text-lg">{companyName}</h1>
              <p className="text-sm text-gray-700">{t('subContractorPortal')}</p>
            </div>
            <div className="flex shrink-0 items-center gap-4 max-sm:gap-2">
              <LanguageToggle />
              {/* Plain link, not next/link: a prefetch of a logout URL would sign the person out. */}
              <a
                href="/api/auth/logout"
                className="inline-flex min-h-[44px] items-center text-sm text-gray-600 hover:text-gray-900"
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
              className="py-3 text-sm font-medium text-indigo-600 border-b-2 border-indigo-600"
            >
              {t('jobs')}
            </Link>
            <Link
              href="/subs/work-orders"
              className="py-3 text-sm font-medium text-gray-700 hover:text-gray-900 border-b-2 border-transparent"
            >
              {t('workOrders')}
            </Link>
          </nav>
        </div>
      </div>

      <main className="max-w-4xl mx-auto px-4 py-4 sm:py-6">
        {/* Stats */}
        <p className="mb-3 text-base font-semibold text-gray-900 sm:hidden">{upcomingJobs.length} {t('upcoming')} · {inProgressJobs.length} {t('inProgress')} · {completedJobs.length} {t('completed')}</p>
        <div className="mb-6 grid grid-cols-3 gap-4 max-sm:hidden">
          <div className="bg-white rounded-lg shadow-sm border p-4 text-center">
            <p className="text-2xl font-bold text-purple-600">{upcomingJobs.length}</p>
            <p className="text-sm text-gray-700">{t('upcoming')}</p>
          </div>
          <div className="bg-white rounded-lg shadow-sm border p-4 text-center">
            <p className="text-2xl font-bold text-indigo-600">{inProgressJobs.length}</p>
            <p className="text-sm text-gray-700">{t('inProgress')}</p>
          </div>
          <div className="bg-white rounded-lg shadow-sm border p-4 text-center">
            <p className="text-2xl font-bold text-green-600">{completedJobs.length}</p>
            <p className="text-sm text-gray-700">{t('completed')}</p>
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
                  ? 'bg-gray-900 text-white'
                  : 'bg-white text-gray-700 border hover:bg-gray-50'
              }`}
            >
              {f === 'all' ? t('all') : getStatusLabel(f)}
            </button>
          ))}
        </div>

        {/* Jobs List */}
        <div className="space-y-3">
          {filteredJobs.length === 0 ? (
            <div className="bg-white rounded-lg shadow-sm border p-8 text-center">
              <p className="text-gray-700">{t('noJobs')}</p>
            </div>
          ) : (
            filteredJobs.map(job => {
              return (
                <Link
                  key={job.id}
                  href={`/subs/jobs/${job.id}`}
                  className="block bg-white rounded-lg shadow-sm border p-4 hover:shadow-md transition-shadow"
                >
                  <div className="flex items-start justify-between mb-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-sm text-gray-600">{job.job_number}</span>
                        <span className={`px-2 py-0.5 text-xs font-medium rounded-full ${statusPillClass('job', job.status)}`}>
                          {getStatusLabel(job.status)}
                        </span>
                      </div>
                      <p className="font-medium text-gray-900 mt-1">{job.customer_name || t('customer')}</p>
                    </div>
                    <span className={`text-xs px-2 py-1 rounded-full ${
                      job.job_type === 'roofing' ? 'bg-blue-100 text-blue-700' :
                      job.job_type === 'siding' ? 'bg-green-100 text-green-700' :
                      'bg-gray-100 text-gray-700'
                    }`}>
                      {job.job_type}
                    </span>
                  </div>

                  <p className="text-sm text-gray-600 mb-2">{job.address_text}</p>

                  {job.scheduled_date && (
                    <div className="flex items-center gap-4 text-sm">
                      <span className="text-gray-900">
                        {new Date(job.scheduled_date + 'T12:00:00').toLocaleDateString('en-US', {
                          weekday: 'short',
                          month: 'short',
                          day: 'numeric'
                        })}
                      </span>
                      {job.scheduled_time_start && (
                        <span className="text-gray-700">{job.scheduled_time_start}</span>
                      )}
                      {job.estimated_duration_hours && (
                        <span className="text-gray-700">{job.estimated_duration_hours}h</span>
                      )}
                    </div>
                  )}

                  {job.product_summary && (
                    <p className="text-xs text-gray-700 mt-2 truncate">{job.product_summary}</p>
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
