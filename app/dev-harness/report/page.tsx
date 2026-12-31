'use client'

/** The roof report builder with a made-up report and no login, for the phone suite (e2e/report-sorting.spec.ts). Gated by ../layout.tsx. */
import { useEffect, useState } from 'react'
import HarnessLook from '../HarnessLook'
import ReportBuilder from '@/components/inspection-report/ReportBuilder'
import { seedReportDoc } from '@/lib/inspection-report/types'

export default function ReportHarness() {
  // made in the browser: the seed's ids are random, so a server render would not match
  const [start, setStart] = useState<{ doc: ReturnType<typeof seedReportDoc>; look: 'arx_charcoal' | 'precision' } | null>(null)
  useEffect(() => {
    const look = new URLSearchParams(window.location.search).get('look') === 'precision' ? 'precision' : 'arx_charcoal'
    setStart({ look, doc: seedReportDoc({ ownerName: 'Jordan Sample', address: '214 Example Ridge Dr, Concord, NC', preparedBy: 'Sam Rep' }) })
  }, [])
  if (!start) return null
  return (
    <>
      <HarnessLook preset={start.look} />
      <ReportBuilder
        reportId="harness"
        opportunityId="harness"
        shareToken="harness"
        pdfGeneratedAt={null}
        pdfSizeBytes={null}
        lastSentTo={null}
        updatedAt="2026-01-01T00:00:00.000Z"
        initialDoc={start.doc}
        initialPhotos={[]}
        customerEmail={null}
        companyShortName="Sample Co"
      />
    </>
  )
}
