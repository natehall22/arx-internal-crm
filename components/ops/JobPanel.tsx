'use client'

/** A job in the side panel on the job board. Reads only what the board already holds and the job page's own gated APIs. */
import * as React from 'react'
import Link from 'next/link'

import JobHistoryList from '@/components/ops/JobHistoryList'
import JobChecklistTab from '@/components/ops/JobChecklistTab'
import { JobCatchUpLine } from '@/components/ops/JobCatchUp'
import PhoneLink from '@/components/PhoneLink'
import { Button } from '@/components/ui/button'
import { PanelActions, PanelCard, PanelFact, SidePanel } from '@/components/ui/side-panel'
import { formatCents, formatDate, formatMoney } from '@/lib/format'
import { jobCancellationReasonLabel, JOB_STATUS_CONFIG } from '@/lib/job-status'
import type { OpsBoardJob } from '@/lib/ops-board-types'
import { handoffPreviewForJobBoard } from '@/lib/project-review'
import type { PanelGuard } from '@/lib/side-panel'
import { PAYMENT_TYPE_LABELS, type JobPaymentSummary } from '@/lib/types/job-payments'

type Props = {
  /** null = closed. */
  jobId: string | null
  job: OpsBoardJob | null
  tab: string | null
  onTabChange: (tab: string) => void
  onClose: () => void
  guard: PanelGuard
  /** Left out = the screen does not know owners, so the line is not shown. */
  ownerName?: string | null
  /** `jobs:financials:view` and `money:record`, decided on the server (the job page's two money gates). */
  canViewCosts: boolean
  canViewBilling: boolean
  /** Job checklists on (decided on the server): a Checklist tab between Overview and Money. */
  checklists?: boolean
  /** `jobs:edit`: an empty Crew or Scheduled tile links to the job page's Schedule & crews card. */
  canEditJobs?: boolean
  /** May edit customers: a missing phone links to the customer to add it. */
  canEditCustomer?: boolean
  /** The Schedule's "Change day, length or crew", in the panel's bottom bar. */
  schedule?: React.ReactNode
}

export default function JobPanel({ jobId, job, tab, onTabChange, onClose, guard, ownerName, canViewCosts, canViewBilling, checklists = false, canEditJobs = false, canEditCustomer = false, schedule }: Props) {
  const status = job ? JOB_STATUS_CONFIG[job.status] : null
  const tabs = job
    ? [
        { value: 'overview', label: 'Overview', content: <Overview job={job} ownerName={ownerName} schedule={schedule} canEditJobs={canEditJobs} canEditCustomer={canEditCustomer} /> },
        ...(checklists ? [{ value: 'checklist', label: 'Checklist', content: <JobChecklistTab key={job.id} jobId={job.id} /> }] : []),
        ...(canViewCosts || canViewBilling ? [{ value: 'money', label: 'Money', content: <Money key={job.id} job={job} canViewCosts={canViewCosts} canViewBilling={canViewBilling} /> }] : []),
        { value: 'history', label: 'History', content: <JobHistoryList key={job.id} jobId={job.id} /> },
      ]
    : undefined
  return (
    <SidePanel
      open={jobId !== null}
      onClose={onClose}
      guard={guard}
      recordKey={jobId ?? undefined}
      returnFocusSelector={jobId ? `[data-job-id="${CSS_ESCAPE(jobId)}"] a[href="/ops/jobs/${CSS_ESCAPE(jobId)}"]` : undefined}
      breadcrumb={job ? <span className="font-mono">{job.job_number}</span> : null}
      title={job ? job.customer?.name || job.address_text || job.job_number : 'Job'}
      status={status ? <span className={`rounded-full px-2.5 py-1 text-ui-sm font-semibold text-ink ${status.pillClass}`}>{status.label}</span> : null}
      fullPageHref={job ? `/ops/jobs/${job.id}` : undefined}
      tabs={tabs}
      tab={tab}
      onTabChange={onTabChange}
    >
      <p>This job isn&apos;t in your list.</p>
    </SidePanel>
  )
}

/** The id comes from the address: keep it from breaking the selector. */
const CSS_ESCAPE = (v: string) => v.replace(/[^A-Za-z0-9_-]/g, '')

function Overview({ job, ownerName, schedule, canEditJobs, canEditCustomer }: { job: OpsBoardJob; ownerName?: string | null; schedule?: React.ReactNode; canEditJobs: boolean; canEditCustomer: boolean }) {
  const scope = handoffPreviewForJobBoard(job.project ?? null)
  const crew = job.assigned_crew?.name || job.assigned_sub?.company_name
  // A finished or cancelled job has nothing left to assign or book.
  const canBook = canEditJobs && !['complete', 'collected', 'cancelled'].includes(job.status)
  const toCrews = (label: string) => (canBook ? { href: `/ops/jobs/${job.id}#job-trades`, label } : undefined)
  const addPhone = !job.customer?.phone && canEditCustomer && job.customer ? { href: `/customers/${job.customer.id}`, label: 'Add phone' } : undefined
  // Empty tiles carry their own link, so the bottom button is only for changing what is already booked.
  const change = schedule ?? (canBook && crew && job.scheduled_date ? (
    <Button asChild variant="secondary">
      <Link href={`/ops/jobs/${job.id}#job-trades`}><CalendarIcon />Edit scheduling</Link>
    </Button>
  ) : null)
  return (
    <div className="flex flex-1 flex-col gap-3">
      <div className="grid grid-cols-2 gap-3">
        <PanelFact label="Crew" empty={!crew} action={crew ? undefined : toCrews('Assign')}>{crew || 'Not assigned'}</PanelFact>
        <PanelFact label="Scheduled" empty={!job.scheduled_date} action={job.scheduled_date ? undefined : toCrews('Schedule')}>{job.scheduled_date ? formatDate(job.scheduled_date) : 'Not scheduled'}</PanelFact>
        <PanelFact label="Phone" empty={!job.customer?.phone} action={addPhone}>
          {addPhone ? null : <PhoneLink value={job.customer?.phone} empty="No phone" className="inline-flex min-h-tap items-center underline" />}
        </PanelFact>
        {ownerName !== undefined ? <PanelFact label="Owner" empty={!ownerName}>{ownerName ?? 'No owner'}</PanelFact> : null}
        {job.development ? <PanelFact label="Development">{job.development.name}{job.development.lot ? ` · Lot ${job.development.lot}` : ''}</PanelFact> : null}
        {job.sale_amount ? <PanelFact label="Price">{formatMoney(job.sale_amount)}</PanelFact> : null}
      </div>
      <PanelFact label="Address" empty={!job.address_text}>{job.address_text || 'No address'}</PanelFact>
      {job.status === 'cancelled' ? <p className="font-semibold">{jobCancellationReasonLabel(job.cancellation_reason)}{job.cancellation_notes ? `: ${job.cancellation_notes}` : ''}</p> : null}
      {job.catch_up ? <JobCatchUpLine catchUp={job.catch_up} /> : null}
      {scope ? (
        <PanelCard title="Scope of work">
          <p className="whitespace-pre-wrap break-words">{scope}</p>
        </PanelCard>
      ) : null}
      {change ? <div className="mt-auto"><PanelActions>{change}</PanelActions></div> : null}
    </div>
  )
}

const CalendarIcon = () => (
  <svg aria-hidden="true" className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 3v4m8-4v4M4 9h16M5 5h14a1 1 0 011 1v13a1 1 0 01-1 1H5a1 1 0 01-1-1V6a1 1 0 011-1z" />
  </svg>
)

type Costs = { materials: number; labor: number; other: number; total: number }

async function getJson<T>(url: string): Promise<T | null> {
  const res = await fetch(url, { cache: 'no-store' }).catch(() => null)
  return res && res.ok ? ((await res.json().catch(() => null)) as T | null) : null
}

function Money({ job, canViewCosts, canViewBilling }: { job: OpsBoardJob; canViewCosts: boolean; canViewBilling: boolean }) {
  // undefined = loading, null = could not load. Both routes check the viewer again on the server.
  const [pay, setPay] = React.useState<JobPaymentSummary | null | undefined>(undefined)
  const [costs, setCosts] = React.useState<Costs | null | undefined>(undefined)
  React.useEffect(() => {
    let live = true
    if (canViewBilling) void getJson<JobPaymentSummary>(`/api/ops/jobs/${job.id}/payments`).then((d) => live && setPay(d))
    if (canViewCosts) void getJson<{ summary: Costs | null }>(`/api/ops/jobs/${job.id}/cost-lines`).then((d) => live && setCosts(d?.summary ?? null))
    return () => {
      live = false
    }
  }, [job.id, canViewBilling, canViewCosts])

  return (
    <div className="flex flex-col gap-4">
      {canViewBilling ? (
        pay === undefined ? <p>Loading…</p> : pay === null ? <p>Could not load payments.</p> : (
          <>
            <PanelCard title="Payments">
            <dl className="divide-y divide-surface-line">
              <Line label="To collect (incl. tax)" value={formatCents(pay.sale_amount_cents)} />
              <Line label="Paid" value={formatCents(pay.collected_cents)} />
              <Balance pay={pay} />
            </dl>
              {pay.payments?.length ? (
                <ul className="divide-y divide-surface-line">
                  {pay.payments.map((p) => (
                    <li key={p.id} className="flex items-baseline justify-between gap-3 py-2">
                      <span>{formatDate(p.paid_at)} · {PAYMENT_TYPE_LABELS[p.payment_type] ?? p.payment_type}{p.funding_status === 'pending' ? ' (pending)' : ''}</span>
                      <span className="font-semibold tabular-nums">{formatCents(p.amount_cents)}</span>
                    </li>
                  ))}
                </ul>
              ) : <p>No payments yet.</p>}
            </PanelCard>
          </>
        )
      ) : (
        job.sale_amount ? <dl className="panel-card"><Line label="Price" value={formatMoney(job.sale_amount)} strong /></dl> : null
      )}
      {canViewCosts ? (
        <PanelCard title="Costs">
          {costs === undefined ? <p>Loading…</p> : costs === null ? <p>Could not load costs.</p> : (
            <dl className="divide-y divide-surface-line">
              <Line label="Materials" value={formatMoney(costs.materials)} />
              <Line label="Labor" value={formatMoney(costs.labor)} />
              <Line label="Other" value={formatMoney(costs.other)} />
              <Line label="Total costs" value={formatMoney(costs.total)} strong />
            </dl>
          )}
        </PanelCard>
      ) : null}
    </div>
  )
}

/** The answer is the summary's own (lib/job-collection.ts); nothing is worked out here. */
function Balance({ pay }: { pay: JobPaymentSummary }) {
  if (pay.paid_in_full) return <Line label="Balance" value="Paid in full" strong />
  if (pay.tm_pending) return <Line label="Balance" value="Still billing (time & materials)" strong />
  return <Line label="Balance owed" value={formatCents(Math.max(0, pay.remaining_cents))} strong />
}

function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex items-baseline justify-between gap-3 py-2 ${strong ? 'text-ui-lg font-bold' : ''}`}>
      <dt>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  )
}
