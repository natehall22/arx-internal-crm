'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

import LeadInspectionScheduleModal from '@/components/leads/LeadInspectionScheduleModal'

type Props = {
  dealId: string
  /** The company's lower-case word for the inspection step (profile term). */
  stepWord: string
  /** Already formatted in the company time zone, e.g. "Thu, Dec 4 at 9:00 AM"; null = nothing booked. */
  bookedLabel: string | null
  /** The booked time has passed with no result yet. */
  overdue?: boolean
  canSchedule: boolean
  /** Why booking is blocked (missing name / phone / address); null = ready. */
  blockedReason?: string | null
  /** Where results are entered; null when the deal has no visit form yet. */
  submitHref: string | null
  submitLabel: string
  rescheduleHref: string | null
  /** The deal has no lead of its own but the customer does: booking is done from that lead (scheduling is lead-keyed). */
  bookFromLead?: { href: string; name: string } | null
}

const BTN = 'inline-flex min-h-[44px] items-center gap-1.5 rounded-ui border px-3 py-2 text-sm font-semibold shadow-sm'

/** Next-step actions for a deal with no inspection result: Schedule (nothing booked) or the booked time + Reschedule, and Submit results. */
export default function DealInspectionActions({ dealId, stepWord, bookedLabel, overdue, canSchedule, blockedReason, submitHref, submitLabel, rescheduleHref, bookFromLead }: Props) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const showSchedule = !bookedLabel && canSchedule && !bookFromLead

  return (
    <div className="mt-3">
      {bookedLabel && (
        <p className="text-sm font-semibold text-gray-900" data-testid="deal-inspection-booked">
          {overdue ? `Was set for ${bookedLabel}` : `Booked for ${bookedLabel}`}
        </p>
      )}
      {!bookedLabel && canSchedule && bookFromLead && (
        <p className="mb-2 text-sm font-medium text-gray-900">
          Book this from <Link href={bookFromLead.href} className="font-semibold text-brand-800 underline">{`${bookFromLead.name}’s lead`}</Link>.
        </p>
      )}
      {showSchedule && blockedReason && <p className="mb-2 text-sm font-medium text-amber-800">{blockedReason}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {showSchedule && (
          <button
            type="button"
            onClick={() => setOpen(true)}
            disabled={Boolean(blockedReason)}
            className={`${BTN} border-brand-700 bg-brand-700 text-white hover:bg-brand-800 disabled:cursor-not-allowed disabled:border-gray-300 disabled:bg-gray-300 disabled:text-gray-700`}
          >
            {`Schedule ${stepWord}`}
          </button>
        )}
        {bookedLabel && rescheduleHref && canSchedule && (
          <Link href={rescheduleHref} className={`${BTN} border-gray-300 bg-white text-gray-900 hover:bg-gray-50`}>
            {`Reschedule ${stepWord}`}
          </Link>
        )}
        {submitHref && (
          <Link href={submitHref} className={`${BTN} border-gray-300 bg-white text-gray-900 hover:bg-gray-50`}>
            {submitLabel} →
          </Link>
        )}
      </div>
      <LeadInspectionScheduleModal dealId={dealId} open={open} onClose={() => setOpen(false)} onScheduled={() => router.refresh()} />
    </div>
  )
}
