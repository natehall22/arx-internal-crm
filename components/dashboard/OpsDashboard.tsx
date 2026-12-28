'use client'

import { useState, useEffect } from 'react'

import { ChevronRight } from 'lucide-react'
import Link from 'next/link'

import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { StatTiles, type StatTile } from '@/components/ui/stat-tiles'
import type { User } from '@/lib/types/database'

interface OpsStats {
  activeJobs: number
  openWorkOrders: number
  pendingMaterials: number
  /** false = no materials-ordering step: the Pending Materials tile is not shown. Left out = true. */
  materialsStep?: boolean
  /** null = this viewer has no job financials (the API leaves money out). */
  outstandingPayments: number | null
}

interface JobNeedingAttention {
  id: string
  job_number: string
  address_text: string
  customer_name: string
  issues: string[]
}

interface RecentMaterialOrder {
  id: string
  job_id: string
  job_number: string
  customer_name?: string
  description: string
  supplier: string | null
  /** null = this viewer has no job financials. */
  amount: number | null
  created_at: string
}

interface OpenWorkOrder {
  id: string
  job_id: string
  job_number: string
  sub_name: string | null
  work_type: string
  assigned_at: string
  is_overdue: boolean
}

interface OpsDashboardProps {
  profile: User
  canJobBoard: boolean
}

type TimeFrame =
  | 'today'
  | 'yesterday'
  | 'week'
  | 'last_week'
  | 'month'
  | 'last_month'
  | 'quarter'
  | 'year'
  | 'all'

const opsTimeFrameLabel: Record<TimeFrame, string> = {
  today: 'today',
  yesterday: 'yesterday',
  week: 'this week',
  last_week: 'last week',
  month: 'this month',
  last_month: 'last month',
  quarter: 'this quarter',
  year: 'this year',
  all: 'all time',
}

export default function OpsDashboard({ profile, canJobBoard }: OpsDashboardProps) {
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [opsTimeframe, setOpsTimeframe] = useState<TimeFrame>('week')
  const [opsMetrics, setOpsMetrics] = useState({
    jobsSold: 0,
    installations: 0,
    cancellations: 0,
  })
  const [opsMetricsLoading, setOpsMetricsLoading] = useState(true)
  const [stats, setStats] = useState<OpsStats>({
    activeJobs: 0,
    openWorkOrders: 0,
    pendingMaterials: 0,
    outstandingPayments: 0,
  })
  const [jobsNeedingAttention, setJobsNeedingAttention] = useState<JobNeedingAttention[]>([])
  const [recentOrders, setRecentOrders] = useState<RecentMaterialOrder[] | null>([])
  const [openWorkOrders, setOpenWorkOrders] = useState<OpenWorkOrder[]>([])

  useEffect(() => {
    loadDashboardData()
  }, [])

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      setOpsMetricsLoading(true)
      try {
        const res = await fetch(`/api/dashboard/ops-metrics?timeframe=${opsTimeframe}`)
        if (!res.ok) return
        const data = await res.json()
        if (cancelled) return
        setOpsMetrics({
          jobsSold: data.jobsSold ?? 0,
          installations: data.installations ?? 0,
          cancellations: data.cancellations ?? 0,
        })
      } catch (e) {
        console.error('ops metrics:', e)
      } finally {
        if (!cancelled) setOpsMetricsLoading(false)
      }
    }
    load()
    return () => {
      cancelled = true
    }
  }, [opsTimeframe])

  const loadDashboardData = async () => {
    try {
      const response = await fetch('/api/dashboard/ops')
      if (response.ok) {
        const data = await response.json()
        setStats(data.stats || {
          activeJobs: 0,
          openWorkOrders: 0,
          pendingMaterials: 0,
          outstandingPayments: 0,
        })
        setJobsNeedingAttention(data.jobsNeedingAttention || [])
        setRecentOrders(data.recentOrders === null ? null : data.recentOrders || [])
        setOpenWorkOrders(data.openWorkOrders || [])
      } else {
        console.error('Error loading ops dashboard:', response.status)
        setLoadFailed(true)
      }
    } catch (error) {
      console.error('Error loading ops dashboard:', error)
      setLoadFailed(true)
    } finally {
      setLoading(false)
    }
  }

  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(amount)
  }

  const formatDate = (dateStr: string) => {
    return new Date(dateStr).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
    })
  }

  if (loading) return <p className="py-12 text-center text-ui-base text-ink" aria-live="polite">Loading…</p>

  if (loadFailed) {
    return <p role="alert" className="py-12 text-center text-ui-base text-ink">Could not load the operations dashboard. Refresh to try again.</p>
  }

  // The same tiles as every other dashboard (components/ui/stat-tiles.tsx).
  const now: StatTile[] = [
    { key: 'active', label: 'Active jobs', icon: 'jobs', value: stats.activeJobs, ...(canJobBoard ? { href: '/ops' } : {}) },
    { key: 'work-orders', label: 'Open work orders', shortLabel: 'Work orders', icon: 'team', value: stats.openWorkOrders },
    ...(stats.materialsStep !== false ? [{ key: 'materials', label: 'Pending materials', shortLabel: 'Materials', icon: 'equipment', value: stats.pendingMaterials }] : []),
    // No job money for this person = no tile, not a dash.
    ...(stats.outstandingPayments != null ? [{ key: 'outstanding', label: 'Outstanding', icon: 'money', money: true as const, value: formatCurrency(stats.outstandingPayments) }] : []),
  ]
  const period: StatTile[] = [
    { key: 'sold', label: 'Jobs sold', icon: 'sisu', value: opsMetricsLoading ? null : opsMetrics.jobsSold },
    { key: 'installs', label: 'Installations', icon: 'jobs', value: opsMetricsLoading ? null : opsMetrics.installations },
    { key: 'cancelled', label: 'Cancellations', icon: 'count', value: opsMetricsLoading ? null : opsMetrics.cancellations },
  ]
  const head = 'flex min-h-[60px] items-center justify-between gap-3 border-b border-surface-line px-4 py-2 sm:px-5'
  const more = 'inline-flex min-h-tap items-center text-ui-sm font-semibold text-ink underline underline-offset-4'
  const row = 'flex min-h-tap items-start justify-between gap-3 px-4 py-3 text-ink sm:px-5'

  return (
    <div className="space-y-4 sm:space-y-6">
      <StatTiles tiles={now} />

      {/* Period production metrics (aligned with sales dashboard timeframes) */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h3 className="text-ui-base font-semibold text-ink">Production metrics for {opsTimeFrameLabel[opsTimeframe]}</h3>
        <select
          value={opsTimeframe}
          onChange={(e) => setOpsTimeframe(e.target.value as TimeFrame)}
          className="min-h-tap w-full rounded-ui border border-surface-line bg-surface px-3 text-ui-base text-ink sm:w-auto"
          aria-label="Time period for production metrics"
        >
          <option value="today">Today</option>
          <option value="yesterday">Yesterday</option>
          <option value="week">This week</option>
          <option value="last_week">Last week</option>
          <option value="month">This month</option>
          <option value="last_month">Last month</option>
          <option value="quarter">This quarter</option>
          <option value="year">This year</option>
          <option value="all">All time</option>
        </select>
      </div>
      <StatTiles tiles={period} />

      <Card className="overflow-hidden p-0">
        <div className={head}>
          <h3 className="text-ui-lg font-semibold text-ink">Jobs needing attention</h3>
          {canJobBoard ? <Link href="/ops" className={more}>View all jobs</Link> : null}
        </div>
        {jobsNeedingAttention.length === 0 ? (
          <p className="px-4 py-4 text-ui-base text-ink sm:px-5">All jobs are on track.</p>
        ) : (
          <ul className="divide-y divide-surface-line">
            {jobsNeedingAttention.slice(0, 5).map((job) => {
              const body = (
                <>
                  <span className="min-w-0">
                    <span className="block break-words text-ui-base font-semibold">{job.customer_name}</span>
                    <span className="block text-ui-sm">{[job.job_number, job.address_text].filter(Boolean).join(' · ')}</span>
                    <span className="mt-1.5 flex flex-wrap gap-1.5">
                      {job.issues.map((issue, idx) => (
                        <Badge key={idx} tone={issue.includes('overdue') ? 'danger' : issue.includes('material') || issue.includes('payment') ? 'warning' : 'neutral'}>{issue}</Badge>
                      ))}
                    </span>
                  </span>
                  {canJobBoard ? <ChevronRight aria-hidden="true" className="h-[18px] w-[18px] shrink-0 self-center text-ink-muted" strokeWidth={1.75} /> : null}
                </>
              )
              return <li key={job.id}>{canJobBoard ? <Link href={`/ops/jobs/${job.id}`} className={`${row} hover:bg-inset`}>{body}</Link> : <div className={row}>{body}</div>}</li>
            })}
          </ul>
        )}
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {recentOrders ? (
        <Card className="overflow-hidden p-0">
          <div className={head}><h3 className="text-ui-lg font-semibold text-ink">Recent material orders</h3></div>
          {recentOrders.length === 0 ? (
            <p className="px-4 py-4 text-ui-base text-ink sm:px-5">No recent material orders.</p>
          ) : (
            <ul className="divide-y divide-surface-line">
              {recentOrders.map((order) => {
                const body = (
                  <>
                    <span className="min-w-0">
                      <span className="block break-words text-ui-base font-semibold">{order.description}</span>
                      <span className="block text-ui-sm">{[order.job_number, order.customer_name, order.supplier].filter(Boolean).join(' · ')}</span>
                    </span>
                    {order.amount != null ? <span className="shrink-0 text-ui-base font-semibold tabular-nums">{formatCurrency(order.amount)}</span> : null}
                  </>
                )
                return <li key={order.id}>{canJobBoard ? <Link href={`/ops/jobs/${order.job_id}#materials-section`} className={`${row} hover:bg-inset`}>{body}</Link> : <div className={row}>{body}</div>}</li>
              })}
            </ul>
          )}
        </Card>
        ) : null}

        <Card className="overflow-hidden p-0">
          <div className={head}>
            <h3 className="text-ui-lg font-semibold text-ink">Open work orders</h3>
            <Link href="/work-orders" className={more}>View all</Link>
          </div>
          {openWorkOrders.length === 0 ? (
            <p className="px-4 py-4 text-ui-base text-ink sm:px-5">No open work orders.</p>
          ) : (
            <ul className="divide-y divide-surface-line">
              {openWorkOrders.slice(0, 8).map((wo) => (
                <li key={wo.id}>
                  <Link href={`/work-orders/${wo.id}`} className={`${row} hover:bg-inset`}>
                    <span className="min-w-0">
                      <span className="block break-words text-ui-base font-semibold">{wo.work_type}</span>
                      <span className="block text-ui-sm">{[wo.job_number, wo.sub_name, formatDate(wo.assigned_at)].filter(Boolean).join(' · ')}</span>
                    </span>
                    {wo.is_overdue ? <Badge tone="danger" className="shrink-0">Overdue</Badge> : null}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  )
}
