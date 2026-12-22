'use client'

import { useState, useMemo } from 'react'
import { useRouter } from 'next/navigation'
import Nav from '@/components/Nav'
import { Select } from '@/components/ui/field'
import Link from 'next/link'
import { tradeColor, NO_TRADE_COLOR } from '@/lib/schedule-filters'
import { CountTo } from '@/components/ui/count-to'

export interface ProductionCalendarJob {
  id: string
  job_number: string
  status: string
  job_type: string
  address_text: string
  scheduled_date: string | null
  scheduled_time_start: string | null
  estimated_duration_hours: number | null
  priority: string
  assigned_crew?: { id: string; name: string; color: string } | null
  assigned_sub?: { id: string; company_name: string } | null
  customer?: { name: string } | null
}

/** Crew filter: roofing jobs carry the legacy crew (assigned_crew), every other company's jobs carry a crew from sub_contractors (assigned_sub); ids never collide. */
export function jobMatchesCrew(job: Pick<ProductionCalendarJob, 'assigned_crew' | 'assigned_sub'>, filterCrew: string): boolean {
  return filterCrew === 'all' || job.assigned_crew?.id === filterCrew || job.assigned_sub?.id === filterCrew
}

/** Own crews and subcontractors listed together, grouped only when both kinds exist (roofing's legacy list has no kind: one flat list). */
export function crewOptionGroups(crews: ProductionCalendarCrew[]): Array<{ label: string | null; crews: ProductionCalendarCrew[] }> {
  const own = crews.filter((c) => c.crew_type === 'our own crew')
  const subs = crews.filter((c) => c.crew_type === 'sub')
  const other = crews.filter((c) => c.crew_type !== 'our own crew' && c.crew_type !== 'sub')
  if (own.length && subs.length) return [{ label: 'Our crews', crews: own }, { label: 'Subcontractors', crews: subs }, ...(other.length ? [{ label: null, crews: other }] : [])]
  return [{ label: null, crews }]
}

export interface ProductionCalendarCrew {
  crew_type?: string
  id: string
  name: string
  color: string
  daily_capacity?: number
}

const DAYS_OF_WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

type Props = {
  jobs: ProductionCalendarJob[]
  crews: ProductionCalendarCrew[]
  /** The company's trades (slug + label): a job's chip takes its trade's color, the same palette as the Visits / All work badges. */
  trades?: Array<{ slug: string; label: string; active?: boolean }>
  canJobBoard: boolean
  /** Inside Jobs → Schedule: no Nav (the page provides it). */
  embedded?: boolean
}

export default function ProductionCalendarClient({ jobs, crews, trades = [], canJobBoard, embedded = false }: Props) {
  const router = useRouter()
  // Crews from sub_contractors (they carry a crew_type) have no real colour: the legend is for the legacy roofing crews only.
  const legendCrews = crews.filter((c) => !c.crew_type)
  const [currentDate, setCurrentDate] = useState(new Date())
  const [viewMode, setViewMode] = useState<'month' | 'week'>('week')
  const [filterCrew, setFilterCrew] = useState<string>('all')

  const getWeekDates = (date: Date) => {
    const start = new Date(date)
    start.setDate(start.getDate() - start.getDay())

    const dates: Date[] = []
    for (let i = 0; i < 7; i++) {
      const d = new Date(start)
      d.setDate(start.getDate() + i)
      dates.push(d)
    }
    return dates
  }

  const getMonthDates = (date: Date) => {
    const year = date.getFullYear()
    const month = date.getMonth()
    const firstDay = new Date(year, month, 1)
    const lastDay = new Date(year, month + 1, 0)

    const dates: { date: Date; isCurrentMonth: boolean }[] = []

    const startPadding = firstDay.getDay()
    for (let i = startPadding - 1; i >= 0; i--) {
      const d = new Date(year, month, -i)
      dates.push({ date: d, isCurrentMonth: false })
    }

    for (let i = 1; i <= lastDay.getDate(); i++) {
      dates.push({ date: new Date(year, month, i), isCurrentMonth: true })
    }

    const endPadding = 42 - dates.length
    for (let i = 1; i <= endPadding; i++) {
      dates.push({ date: new Date(year, month + 1, i), isCurrentMonth: false })
    }

    return dates
  }

  const weekDates = useMemo(() => getWeekDates(currentDate), [currentDate])
  const monthDates = useMemo(() => getMonthDates(currentDate), [currentDate])

  const getJobsForDate = (date: Date) => {
    const dateStr = date.toISOString().split('T')[0]
    return jobs.filter((job) => {
      if (job.scheduled_date?.split('T')[0] !== dateStr) return false
      if (!jobMatchesCrew(job, filterCrew)) return false
      return true
    })
  }

  const navigateWeek = (direction: number) => {
    const newDate = new Date(currentDate)
    newDate.setDate(newDate.getDate() + direction * 7)
    setCurrentDate(newDate)
  }

  const navigateMonth = (direction: number) => {
    const newDate = new Date(currentDate)
    newDate.setMonth(newDate.getMonth() + direction)
    setCurrentDate(newDate)
  }

  const goToToday = () => {
    setCurrentDate(new Date())
  }

  const isToday = (date: Date) => {
    const today = new Date()
    return date.toDateString() === today.toDateString()
  }

  const formatDateHeader = () => {
    if (viewMode === 'week') {
      const start = weekDates[0]
      const end = weekDates[6]
      if (start.getMonth() === end.getMonth()) {
        return `${MONTHS[start.getMonth()]} ${start.getDate()} - ${end.getDate()}, ${start.getFullYear()}`
      }
      return `${MONTHS[start.getMonth()]} ${start.getDate()} - ${MONTHS[end.getMonth()]} ${end.getDate()}, ${start.getFullYear()}`
    }
    return `${MONTHS[currentDate.getMonth()]} ${currentDate.getFullYear()}`
  }

  /** Trade color first (the shared palette); a job with no known trade keeps its crew color, else neutral. */
  const colorOf = (job: ProductionCalendarJob) => {
    const c = tradeColor(job.job_type, trades)
    return c !== NO_TRADE_COLOR ? c : job.assigned_crew?.color || NO_TRADE_COLOR
  }
  const activeTrades = trades.filter((t) => t.active !== false)
  const tradeNameOf = (job: ProductionCalendarJob) => trades.find((t) => t.slug === job.job_type)?.label ?? ''

  const JobCard = ({ job }: { job: ProductionCalendarJob }) => {
    const bgColor = colorOf(job)

    return (
      <div
        onClick={() => canJobBoard && router.push(`/ops/jobs/${job.id}`)}
        className={`px-2 py-1.5 rounded text-sm transition mb-1 ${canJobBoard ? 'cursor-pointer hover:opacity-90' : 'cursor-default'}`}
        style={{
          backgroundColor: `${bgColor}26`,
          borderLeft: `4px solid ${bgColor}`,
        }}
      >
        <div className="font-semibold text-gray-900 truncate">
          {job.customer?.name || job.address_text.split(',')[0]}
        </div>
        <div className="text-gray-800 truncate">
          {[tradeNameOf(job), job.assigned_crew?.name || job.assigned_sub?.company_name || 'Unassigned'].filter(Boolean).join(' · ')}
        </div>
      </div>
    )
  }

  return (
    <div className={embedded ? '' : 'min-h-screen bg-gray-50'}>
      {!embedded && <Nav />}

      <div className="max-w-[1800px] mx-auto px-4 py-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Production Calendar</h1>
            <p className="text-gray-700 text-sm">View and manage scheduled jobs</p>
          </div>
          <div className="flex items-center gap-3">
            <Link
              href={canJobBoard ? '/ops' : '/ops/dashboard'}
              className="px-4 py-2 border border-gray-300 bg-white rounded-lg hover:bg-gray-50 text-sm font-medium text-gray-700"
            >
              {canJobBoard ? '← Back to Board' : '← Ops Dashboard'}
            </Link>
          </div>
        </div>

        <div className="bg-white rounded-lg border p-4 mb-6">
          <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => (viewMode === 'week' ? navigateWeek(-1) : navigateMonth(-1))}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center hover:bg-gray-100 rounded-lg"
                aria-label="Previous"
              >
                <svg className="w-5 h-5 text-gray-800" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                </svg>
              </button>
              <h2 className="text-lg font-semibold text-gray-900 min-w-[250px] text-center">
                {formatDateHeader()}
              </h2>
              <button
                type="button"
                onClick={() => (viewMode === 'week' ? navigateWeek(1) : navigateMonth(1))}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center hover:bg-gray-100 rounded-lg"
                aria-label="Next"
              >
                <svg className="w-5 h-5 text-gray-800" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                </svg>
              </button>
              <button
                type="button"
                onClick={goToToday}
                className="min-h-[44px] px-4 text-sm font-semibold text-gray-900 bg-white border border-gray-400 rounded-lg hover:bg-gray-100"
              >
                Today
              </button>
            </div>

            <div className="flex items-center gap-3">
              <Select
                aria-label="Crew"
                value={filterCrew}
                onChange={(e) => setFilterCrew(e.target.value)}
                className="min-h-tap w-auto min-w-0 max-w-full text-base"
              >
                <option value="all">All Crews</option>
                {crewOptionGroups(crews).map((g) =>
                  g.label ? (
                    <optgroup key={g.label} label={g.label}>
                      {g.crews.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </optgroup>
                  ) : g.crews.map((c) => <option key={c.id} value={c.id}>{c.name}</option>),
                )}
              </Select>
              <div className="flex border border-gray-300 rounded-lg overflow-hidden">
                <button
                  type="button"
                  onClick={() => setViewMode('week')}
                  className={`min-h-[44px] px-4 text-sm ${viewMode === 'week' ? 'bg-brand-700 text-white' : 'bg-white text-gray-700'}`}
                >
                  Week
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('month')}
                  className={`min-h-[44px] px-4 text-sm ${viewMode === 'month' ? 'bg-brand-700 text-white' : 'bg-white text-gray-700'}`}
                >
                  Month
                </button>
              </div>
            </div>
          </div>
        </div>

        {(legendCrews.length > 0 || activeTrades.length > 0) && (
          <div className="bg-white rounded-lg border p-4 mb-6">
            <div className="flex flex-wrap items-center gap-4">
              {activeTrades.length > 0 && (
                <>
                  <span className="text-sm font-medium text-gray-800">Trades:</span>
                  {activeTrades.map((t) => (
                    <div key={t.slug} className="flex items-center gap-2">
                      <div className="w-3 h-3 rounded-full" style={{ backgroundColor: tradeColor(t.slug, trades) }} />
                      <span className="text-sm text-gray-800">{t.label}</span>
                    </div>
                  ))}
                </>
              )}
              {legendCrews.length > 0 && (
                <>
                  <span className="text-sm font-medium text-gray-700">Crews:</span>
              {legendCrews.map((crew) => (
                <div key={crew.id} className="flex items-center gap-2">
                  <div className="w-3 h-3 rounded-full" style={{ backgroundColor: crew.color }} />
                  <span className="text-sm text-gray-800">{crew.name}</span>
                </div>
              ))}
                </>
              )}
            </div>
          </div>
        )}

        {viewMode === 'week' && (
          <div className="bg-white rounded-lg border overflow-hidden">
            <div className="grid grid-cols-7 border-b">
              {weekDates.map((date, idx) => (
                <div
                  key={idx}
                  className={`p-3 text-center border-r last:border-r-0 ${isToday(date) ? 'bg-brand-50' : ''}`}
                >
                  <div className="text-xs text-gray-700 uppercase">{DAYS_OF_WEEK[date.getDay()]}</div>
                  <div className={`text-lg font-semibold ${isToday(date) ? 'text-brand-700' : 'text-gray-900'}`}>
                    {date.getDate()}
                  </div>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-7 min-h-[500px]">
              {weekDates.map((date, idx) => {
                const dayJobs = getJobsForDate(date)
                return (
                  <div
                    key={idx}
                    className={`p-2 border-r last:border-r-0 ${isToday(date) ? 'bg-brand-50/30' : ''}`}
                  >
                    {dayJobs.length === 0 ? (
                      <div className="text-center text-gray-700 text-sm py-4">
                        No jobs
                      </div>
                    ) : (
                      dayJobs.map((job) => <JobCard key={job.id} job={job} />)
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {viewMode === 'month' && (
          <div className="bg-white rounded-lg border overflow-hidden">
            <div className="grid grid-cols-7 border-b bg-gray-50">
              {DAYS_OF_WEEK.map((day) => (
                <div key={day} className="p-3 text-center text-xs font-medium text-gray-700 uppercase">
                  {day}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-7">
              {monthDates.map(({ date, isCurrentMonth }, idx) => {
                const dayJobs = getJobsForDate(date)
                return (
                  <div
                    key={idx}
                    className={`min-h-[120px] p-2 border-r border-b ${!isCurrentMonth ? 'bg-gray-50' : ''} ${isToday(date) ? 'bg-brand-50/50' : ''}`}
                  >
                    <div
                      className={`text-sm font-medium mb-1 ${
                        isToday(date) ? 'text-brand-700' : isCurrentMonth ? 'text-gray-900' : 'text-gray-600'
                      }`}
                    >
                      {date.getDate()}
                    </div>
                    <div className="space-y-1">
                      {dayJobs.slice(0, 3).map((job) => (
                        <div
                          key={job.id}
                          onClick={() => canJobBoard && router.push(`/ops/jobs/${job.id}`)}
                          className={`px-1.5 py-0.5 rounded text-xs truncate ${canJobBoard ? 'cursor-pointer' : 'cursor-default'}`}
                          style={{
                            backgroundColor: `${colorOf(job)}26`,
                            borderLeft: `4px solid ${colorOf(job)}`,
                            color: 'rgb(var(--p-t-ink, 44 44 42))',
                          }}
                        >
                          {job.customer?.name || job.job_number}
                        </div>
                      ))}
                      {dayJobs.length > 3 && (
                        <div className="text-xs text-gray-700 pl-1">+{dayJobs.length - 3} more</div>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        <div className="mt-6 grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="bg-white rounded-lg border p-4">
            <div className="text-2xl font-bold text-gray-900"><CountTo value={jobs.length} /></div>
            <div className="text-sm text-gray-700">Scheduled Jobs</div>
          </div>
          <div className="bg-white rounded-lg border p-4">
            <div className="text-2xl font-bold text-brand-700">
              <CountTo value={jobs.filter((j) => j.status === 'in_progress').length} />
            </div>
            <div className="text-sm text-gray-700">In Progress</div>
          </div>
          <div className="bg-white rounded-lg border p-4">
            <div className="text-2xl font-bold text-purple-600"><CountTo value={getJobsForDate(new Date()).length} /></div>
            <div className="text-sm text-gray-700">Today</div>
          </div>
          <div className="bg-white rounded-lg border p-4">
            <div className="text-2xl font-bold text-green-600">
              <CountTo value={weekDates.reduce((sum, date) => sum + getJobsForDate(date).length, 0)} />
            </div>
            <div className="text-sm text-gray-700">This Week</div>
          </div>
        </div>
      </div>
    </div>
  )
}
