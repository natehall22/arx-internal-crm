'use client'

import { useState } from 'react'

import { CrewCoaching } from '@/components/coaching/CrewCoaching'
import { ReportHeader } from '@/components/reports/ReportHeader'
import { PageShell } from '@/components/ui/page-shell'

/** Team Coaching for someone who runs crews and coaches no salespeople (operations): the crews, with no switch. */
export function CrewsOnly({ tabs }: { tabs: React.ReactNode }) {
  const [openCrew, setOpenCrew] = useState<string | null>(null)
  return (
    <PageShell>
      <ReportHeader title="Reports" line="Each crew, judged by the size of its jobs." tabs={tabs} />
      <CrewCoaching openId={openCrew} onOpen={setOpenCrew} />
    </PageShell>
  )
}
