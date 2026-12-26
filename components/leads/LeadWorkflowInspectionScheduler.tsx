'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { CalendarPlus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import LeadInspectionScheduleModal from '@/components/leads/LeadInspectionScheduleModal'

type Props = {
  leadId: string
  canScheduleInspection: boolean
  hasActiveInspectionSlot: boolean
  missingFields: string[]
  activeInspectionLabel?: string | null
  /** The company's lower-case word for the inspection step (profile term; roofing: 'inspection'). */
  stepWord?: string
  /** A quieter Book button beside another next step; shows nothing when it can't book. */
  secondary?: boolean
}

/** Opens CRM inspection scheduling (team RR + slots). */
export default function LeadWorkflowInspectionScheduler({
  leadId,
  canScheduleInspection,
  hasActiveInspectionSlot,
  missingFields,
  activeInspectionLabel,
  stepWord = 'inspection',
  secondary = false,
}: Props) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const readyToSchedule = canScheduleInspection && !hasActiveInspectionSlot && missingFields.length === 0
  const disabledReason = !canScheduleInspection
    ? 'Your role does not include Create Appointments. Ask an admin to add scheduling access.'
    : hasActiveInspectionSlot
      ? `This lead already has an active ${stepWord}${activeInspectionLabel ? ` for ${activeInspectionLabel}` : ''}.`
      : missingFields.length > 0
        ? `Save ${missingFields.join(', ')} before scheduling.`
        : null

  return (
    <>
      {/* The lead page's one next step: opens the same picker (team round-robin or one person). */}
      {readyToSchedule ? (
        <Button type="button" variant={secondary ? 'secondary' : undefined} className="w-full sm:w-auto" onClick={() => setOpen(true)}>
          <CalendarPlus aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} />
          {`Book ${stepWord}`}
        </Button>
      ) : disabledReason && !secondary ? (
        <p className="text-ui-base text-ink">{disabledReason}</p>
      ) : null}

      <LeadInspectionScheduleModal
        leadId={leadId}
        open={open}
        onClose={() => setOpen(false)}
        onScheduled={() => router.refresh()}
      />
    </>
  )
}
