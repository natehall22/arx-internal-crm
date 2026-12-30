'use client'

import Link from 'next/link'
import { useLayoutEffect, useRef, useState } from 'react'

import CloseOutAppointments from '@/components/ops/CloseOutAppointments'
import FixPayPlanButton from '@/components/ops/FixPayPlanButton'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import { cn } from '@/lib/cn'
import { formatDate } from '@/lib/format'
import type { DataHealthReport } from '@/lib/data-health'
import { stripCountry } from '@/lib/places-address'
import { buildNeedsView, filterOfArea, TOP_N, type NeedsFilter } from '@/lib/needs-you-view'

// Every problem card sits in one flow; on a wide screen each goes into the shorter of two columns (useShorterColumn).
const CARD = 'look-card mb-3 self-start rounded-card border bg-surface p-4 shadow-card'
const AREA_WORD = { money: 'Money', ops: 'Ops' } as const

/** One problem, one button. Full width under its words on a phone. */
function Fix({ href, label }: { href: string; label: string }) {
  return <Button asChild variant="secondary" className="h-auto w-full shrink-0 whitespace-normal text-center hover:border-accent hover:bg-accent-soft sm:w-auto"><Link href={href}>{label}</Link></Button>
}

/**
 * Two columns where each card (`data-flow`) goes into whichever is shorter. A dense grid of 1px rows does the placing: each card
 * spans its own measured height, so the DOM stays one list in priority order. Narrow screens are a plain single column.
 */
function useShorterColumn() {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = ref.current
    const wide = window.matchMedia?.('(min-width: 1280px)')
    if (!box || !wide) return
    const cards = () => Array.from(box.querySelectorAll<HTMLElement>('[data-flow]'))
    const place = () => {
      // 12 = the card's mb-3, which the span has to include.
      for (const c of cards()) c.style.gridRowEnd = wide.matches ? `span ${c.offsetHeight + 12}` : ''
      box.style.gridAutoRows = wide.matches ? '1px' : ''
      box.style.gridAutoFlow = wide.matches ? 'row dense' : ''
    }
    place()
    const seen = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    for (const c of cards()) seen?.observe(c)
    wide.addEventListener?.('change', place)
    return () => {
      seen?.disconnect()
      wide.removeEventListener?.('change', place)
    }
  })
  return ref
}

/**
 * "Needs you": one card per job with all its issues (what holds pay on an open job first), pay-plan items as one card at the
 * top, past appointments as one card; top 10 with "Show all", filter by type. The server decides WHICH rows reach this
 * component (lib/data-health.ts needsYouAudience); this only lays them out.
 */
export default function NeedsYouList({ report, canFixPayPlans = false, audience = 'owner' }: { report: DataHealthReport; canFixPayPlans?: boolean; audience?: 'owner' | 'ops' }) {
  const [filter, setFilter] = useState<NeedsFilter>('all')
  const [showAllJobs, setShowAllJobs] = useState(false)
  const [showAllAppts, setShowAllAppts] = useState(false)
  const view = buildNeedsView(report, filter)
  const flow = useShorterColumn()
  const jobs = showAllJobs ? view.jobs : view.jobs.slice(0, TOP_N)
  const appts = showAllAppts ? view.appointments : view.appointments.slice(0, TOP_N)
  const pick = (f: NeedsFilter) => {
    setFilter(f)
    setShowAllJobs(false)
    setShowAllAppts(false)
  }
  const nothing = view.plans.length === 0 && view.ended.length === 0 && view.jobs.length === 0 && view.appointments.length === 0

  return (
    <section className="mb-6 text-ink" aria-labelledby="needs-you-heading">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 id="needs-you-heading" className="text-ui-xl font-semibold">
          Needs you
        </h2>
        <span className="text-ui-base font-semibold tabular-nums">{report.count === 0 ? 'All clear' : `${report.count} to fix`}</span>
      </div>
      {/* The pay sentence only when a job is actually marked; otherwise it warns about nothing. */}
      {audience !== 'owner' || report.jobs.some((j) => j.problems.some((p) => p.blocksPay)) ? (
        <p className="mb-3 mt-1 text-ui-base">
          {audience === 'owner' ? 'Payroll won’t pay a job marked “Holds pay” until it’s fixed.' : 'Jobs and appointments with missing info.'}
        </p>
      ) : <div className="mb-3" />}

      {report.count === 0 ? (
        <p className={cn(CARD, 'border-surface-line text-ui-base')}>Nothing needs you right now.</p>
      ) : (
        <>
          {audience === 'owner' && (
            <Segmented
              label="Filter by type"
              value={filter}
              onChange={pick}
              className="mb-3 w-full sm:w-auto"
              items={[{ value: 'all', label: `All (${view.counts.all})` }, { value: 'money', label: `Money (${view.counts.money})` }, { value: 'ops', label: `Ops (${view.counts.ops})` }]}
            />
          )}

          {nothing ? <p className="text-ui-base">Nothing of that type.</p> : null}

          <div ref={flow} className="xl:grid xl:grid-cols-2 xl:items-start xl:gap-x-3">
              {view.ended.length > 0 && (
                <div className={cn(CARD, 'border-surface-line')} data-tint="none" data-card="ended-plans" data-flow>
                  <p className="flex flex-col items-start gap-1 text-ui-base font-semibold">
                    <span>{view.ended.length} {view.ended.length === 1 ? 'person has' : 'people have'} no pay plan because theirs was ended</span>
                    <Badge tone="danger">Paid nothing</Badge>
                  </p>
                  <p className="mb-3 mt-1 break-words text-ui-base">{view.ended.map((p) => `${p.name} (${p.roleLabel}, ended ${formatDate(p.endedOn)})`).join('; ')}</p>
                  <Fix href="/admin/comp-plans" label="Assign a plan" />
                </div>
              )}

              {view.plans.length > 0 && (
                <div className={cn(CARD, 'border-surface-line')} data-tint="none" data-card="pay-plans" data-flow>
                  <p className="flex flex-col items-start gap-1 text-ui-base font-semibold">
                    <span>Pay plans</span>
                    <Badge tone="danger">Paid nothing</Badge>
                  </p>
                  <ul className="divide-y divide-surface-line">
                    {view.plans.map((gap) => (
                      <li key={`plan-${gap.kind ?? 'no_plan'}-${gap.role}`} className="flex flex-col gap-2 py-3 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
                        <span className="min-w-0 text-ui-base">
                          <span className="font-semibold">
                            {gap.people.length} {gap.people.length === 1 ? 'person has' : 'people have'} no pay plan{gap.kind === 'sale_date' ? ' on a sale date — those jobs wait' : ''}
                          </span>
                          <span className="block break-words">{gap.roleLabel}: {gap.people.map((p) => (p.detail ? `${p.name} (${p.detail})` : p.name)).join(', ')}</span>
                        </span>
                        {gap.suggestion && canFixPayPlans ? (
                          <FixPayPlanButton role={gap.role} compPlanId={gap.suggestion.id} label={`Use ${gap.suggestion.name} (${gap.suggestion.ratePercent}%) for all ${gap.roleLabel}s`} />
                        ) : (
                          <Fix href="/admin/comp-plans" label="Choose a plan" />
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

          {view.jobs.length > 0 && (
            <ul className="contents" data-card="jobs">
              {jobs.map(({ job, openHolds }) => (
                <li key={job.jobId} className={cn(CARD, 'min-w-0', openHolds ? 'border-red-300' : 'border-surface-line')} data-job={job.jobNumber} data-flow>
                  <Link href={`/ops/jobs/${job.jobId}`} className="flex min-h-tap flex-wrap content-center items-baseline gap-x-2">
                    <span className="text-ui-lg font-semibold underline underline-offset-2">Job {job.jobNumber}</span>
                    {job.problems.some((p) => p.blocksPay) && <Badge tone="danger" className="self-center whitespace-nowrap">Holds pay</Badge>}
                    {job.addressText && <span className="min-w-0 break-words text-ui-base">{stripCountry(job.addressText)}</span>}
                  </Link>
                  <ul className="divide-y divide-surface-line">
                    {job.problems.map((p) => (
                      <li key={p.code} className="flex flex-col gap-2 py-3 last:pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                        <span className="min-w-0 text-ui-base">
                          <span className="mr-1.5 font-semibold">{AREA_WORD[filterOfArea(p.area)]}:</span>
                          {p.message}
                        </span>
                        <Fix href={p.fixHref} label={p.fixLabel} />
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          )}
          {view.appointments.length > 0 && (
            <div className={cn(CARD, 'border-surface-line')} data-tint="none" data-card="appointments" data-flow>
              <p className="text-ui-base font-semibold">
                {view.appointments.length} past appointment{view.appointments.length === 1 ? '' : 's'} with no outcome logged
              </p>
              <ul className="divide-y divide-surface-line">
                {appts.map((appt) => (
                  <li key={appt.appointmentId} className="flex flex-col gap-2 py-3 last:pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                    <span className="min-w-0 text-ui-base">
                      {/* The card's title already says why; the line says which one. */}
                      {appt.addressText ? stripCountry(appt.addressText) : appt.problems[0]?.message}
                    </span>
                    {appt.problems[0] && <Fix href={appt.problems[0].fixHref} label={appt.problems[0].fixLabel} />}
                  </li>
                ))}
              </ul>
              {view.appointments.length > TOP_N && (
                <Button variant="secondary" aria-expanded={showAllAppts} onClick={() => setShowAllAppts((v) => !v)} className="mt-3 w-full sm:w-auto">
                  {showAllAppts ? 'Show fewer' : `Show all (${view.appointments.length})`}
                </Button>
              )}
            </div>
          )}
          </div>
          {view.jobs.length > TOP_N && (
            <Button variant="secondary" aria-expanded={showAllJobs} onClick={() => setShowAllJobs((v) => !v)} className="w-full sm:w-auto">
              {showAllJobs ? 'Show fewer jobs' : `Show all (${view.jobs.length})`}
            </Button>
          )}
        </>
      )}
      {audience === 'owner' && report.hiddenOldAppointments !== undefined && <CloseOutAppointments hidden={report.hiddenOldAppointments} />}
    </section>
  )
}
