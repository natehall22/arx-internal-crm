'use client'

import { Suspense } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { Settings } from 'lucide-react'

import AppointmentsList from '@/components/appointments/AppointmentsList'
import CalendarView from '@/components/appointments/CalendarView'
import ScheduleView from '@/components/appointments/ScheduleView'
import { Button } from '@/components/ui/button'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell } from '@/components/ui/page-shell'
import { Segmented } from '@/components/ui/segmented'
import { useOrgProfile } from '@/hooks/useOrgFeatures'
import { apptViewFromParam } from '@/lib/appointment-tiles'
import { appointmentsWord } from '@/lib/industry-profiles'

/**
 * Appointments: the one home for inspections and closes. List and Calendar are two views of the same thing
 * (/appointments, /appointments?view=calendar); picking a new time (?reschedule=ID) happens here too.
 * Replaces the separate /appointments, /calendar and /schedule screens (those URLs redirect here).
 * Round-robin / Google / appointment-type setup stays in Settings → Appointment scheduling.
 */
function Hub() {
  const params = useSearchParams()
  // Roofing keeps "Appointments" / "Inspections and closes" exactly; other profiles use their own visit word.
  const visitWord = useOrgProfile().terms.inspection
  const title = appointmentsWord(visitWord)
  const reschedule = params.get('reschedule')
  const view = params.get('view') === 'calendar' ? 'calendar' : 'list'
  return (
    <PageShell width="list">
        {reschedule ? (
          <ScheduleView />
        ) : (
          <>
            <PageHeader
              title={title}
              // Phone: the switch and gear sit beside a short title; under a long one they take the next row, gear at the right edge.
              className="pb-0 max-sm:flex-row max-sm:flex-wrap max-sm:items-center [&>div:first-child]:max-sm:flex-auto [&>div:last-child]:max-sm:grow"
              actions={
                <div className="flex grow items-center justify-between gap-2">
                  <Segmented label={`${title} views`} value={view} onChange={() => {}} items={[{ value: 'list', label: 'List', href: '/appointments' }, { value: 'calendar', label: 'Calendar', href: '/appointments?view=calendar' }]} />
                  <Button asChild variant="secondary" size="icon"><Link href="/admin/scheduling" aria-label="Scheduling settings" title="Scheduling settings"><Settings aria-hidden="true" className="h-5 w-5" strokeWidth={1.75} /></Link></Button>
                </div>
              }
            />
            {view === 'calendar' ? <CalendarView /> : <AppointmentsList view={apptViewFromParam(params.get('view'))} visitWord={visitWord} />}
          </>
        )}
    </PageShell>
  )
}

export default function AppointmentsPage() {
  return (
    <Suspense fallback={null}>
      <Hub />
    </Suspense>
  )
}
