'use client'

import { useAgreementName, useRoofingWord } from '@/hooks/useOrgFeatures'
import { agreementTitleInLabel } from '@/lib/contracts/terms'
import type { ClientOrgProfile } from '@/lib/org-profile'
import Link from 'next/link'

import { filesDocHref } from '@/lib/files/files-object'

type LinkJob = {
  id: string
  customer?: { id: string } | null
  installation_agreement?: { pdf_url: string | null; status: string; agreement_type?: string | null } | null
  roof_report?: { id: string; pdf_generated_at: string | null } | null
  sold_scope?: unknown
  /** The server's `loadJobRoofWork` answer. */
  roof_work?: boolean
}

/** Desktop side panel: the documents people open all day, one tap each. */
export default function JobQuickLinks({ job, orgProfile = null }: { job: LinkJob; orgProfile?: ClientOrgProfile | null }) {
  // The job page passes its server-resolved profile so the first paint says the company's word, not roofing's.
  const rw = useRoofingWord(orgProfile)
  const agreementName = useAgreementName(orgProfile)
  const row = 'flex min-h-[44px] items-center justify-between rounded-lg px-3 text-sm font-medium text-[#2c2c2a] hover:bg-gray-50'
  const agreement = job.installation_agreement?.status === 'completed' ? job.installation_agreement : null
  return (
    <nav aria-label="Job documents" className="rounded-xl border bg-white p-2 shadow-sm">
      <p className="px-3 pb-1 pt-2 text-sm font-semibold uppercase tracking-wide text-[#2c2c2a]">Documents</p>
      <a className={row} href={`/api/ops/jobs/${job.id}/run-sheet/pdf`} target="_blank" rel="noopener noreferrer">Crew run sheet <span aria-hidden>↗</span></a>
      {job.sold_scope && job.roof_work ? (
        <a className={row} href={`/api/ops/jobs/${job.id}/material-order/pdf`} target="_blank" rel="noopener noreferrer">Supplier order sheet <span aria-hidden>↗</span></a>
      ) : null}
      {agreement?.pdf_url ? (
        <a className={row} href={filesDocHref(null, agreement.pdf_url) ?? undefined} target="_blank" rel="noopener noreferrer">
          {agreementTitleInLabel(agreement.agreement_type, agreementName)} <span aria-hidden>↗</span>
        </a>
      ) : null}
      {job.roof_report?.pdf_generated_at ? (
        <a className={row} href={`/api/inspection-reports/${job.roof_report.id}/pdf?redirect=1`} target="_blank" rel="noopener noreferrer">{rw('Roof report', 'Report')} <span aria-hidden>↗</span></a>
      ) : null}
      {job.customer ? <Link className={row} href={`/customers/${job.customer.id}`}>Customer file <span aria-hidden>→</span></Link> : null}
    </nav>
  )
}
