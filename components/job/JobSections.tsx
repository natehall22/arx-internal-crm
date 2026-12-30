'use client'

import { MapPin, StickyNote } from 'lucide-react'

import { Button, buttonVariants } from '@/components/ui/button'
import { boardColumnStatuses, JOB_STATUS_CONFIG, type JobStatus } from '@/lib/job-status'
import type { JobNext } from '@/lib/job-tabs'

/**
 * The ONE stage control and the ONE next step, inside the job's header card. The stages are the board's statuses (same words,
 * same order); a builder's lot passes its own lot stages. `action` is the next step's button.
 */
export function JobProgressNext({
  status,
  materialsStep,
  stages,
  next,
  action,
  hideStrip = false,
  shortLabels = false,
  'data-fix': dataFix,
}: {
  /** The page above already shows the steps (the Customer File header). */
  hideStrip?: boolean
  /** A narrow column (the Customer File): "Materials" for the materials step, so no label is cut off. */
  shortLabels?: boolean
  /** The "Fix it" keys the next-step line answers. */
  'data-fix'?: string
  /** The status the strip stands at (a paused job: where it paused). */
  status: string
  materialsStep: boolean
  /** Lot jobs: the lot stage names and which one this job is in. Left out = the board's statuses. */
  stages?: { labels: readonly string[]; index: number } | null
  /** null = nothing to say (a cancelled job). */
  next: JobNext | null
  action?: React.ReactNode
}) {
  const steps = [...boardColumnStatuses(materialsStep), 'collected'] as JobStatus[]
  const raw = steps.indexOf(status as JobStatus)
  // A job marked materials while that step is off waits in Sold, like on the board.
  const labels = stages?.labels ?? steps.map((s) => (shortLabels && s === 'materials' ? 'Materials' : JOB_STATUS_CONFIG[s]?.label ?? s))
  const at = stages ? stages.index : raw >= 0 ? raw : status === 'materials' ? 0 : -1
  // "Completed" and "Collected" are things that happened: their step is green, not the "you are here" color.
  const finished = stages ? at === labels.length - 1 : status === 'complete' || status === 'collected'
  return (
    <div className="flex flex-col gap-4 max-md:gap-2">
      {at >= 0 && !hideStrip ? (
        <div data-testid="job-progress">
          <ol className="flex gap-1.5" aria-label="Job progress">
            {labels.map((label, i) => (
              <li key={label} aria-current={i === at ? 'step' : undefined} className="min-w-0 flex-1">
                <span aria-hidden="true" className={`block h-2 rounded-full ${i < at || (i === at && finished) ? 'bg-green-700' : i === at ? 'bg-brand-700' : 'bg-surface-line'}`} />
                <span className={`mt-1.5 hidden truncate text-center text-ui-sm sm:block ${i === at ? 'font-semibold text-ink' : i < at ? 'text-ink' : 'text-ink-muted'}`}>
                  {label}
                </span>
                <span className="sr-only sm:hidden">{label}</span>
                {i < at ? <span className="sr-only"> (done)</span> : i === at ? <span className="sr-only"> (now)</span> : null}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2" data-testid="job-next" data-fix={dataFix}>
        {next ? (
          <p className="min-w-0 flex-1 basis-56 text-ui-base text-ink max-md:basis-32">
            <span className="mr-1.5 font-semibold">Next:</span>
            {next.short ? <><span className="sm:hidden">{next.short}</span><span className="max-sm:hidden">{next.text}</span></> : next.text}
          </p>
        ) : <span className="flex-1" />}
        {action}
      </div>
    </div>
  )
}

/** Phone only: call, text, the map, the next step and Notes stay in reach at the bottom (above the app's own bottom bar). */
export function JobPhoneBar({
  contact,
  mapHref,
  action,
  onNotes,
}: {
  /** The logging Call / Text buttons (`ContactActions`). */
  contact?: React.ReactNode
  mapHref: string | null
  action?: React.ReactNode
  onNotes: () => void
}) {
  return (
    <div className="fixed inset-x-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-30 flex items-center gap-2 border-t border-surface-line bg-surface p-2 md:hidden" data-testid="job-phone-bar">
      {contact}
      {mapHref ? (
        <a href={mapHref} target="_blank" rel="noopener noreferrer" aria-label="Map" className={buttonVariants({ variant: 'secondary', size: 'icon' })}>
          <MapPin aria-hidden="true" className="h-5 w-5" strokeWidth={1.75} />
        </a>
      ) : null}
      <div className="flex min-w-0 flex-1 [&>*]:min-w-0 [&>*]:flex-1 [&>*]:whitespace-normal [&>*]:px-2 [&>*]:leading-tight">{action}</div>
      <Button type="button" variant="secondary" size="icon" aria-label="Notes" onClick={onNotes}>
        <StickyNote aria-hidden="true" className="h-5 w-5" strokeWidth={1.75} />
      </Button>
    </div>
  )
}
