'use client'

import { Children } from 'react'

import { useRoofingWord } from '@/hooks/useOrgFeatures'
import { agreementTitleInLabel } from '@/lib/contracts/terms'
import type { ClientOrgProfile } from '@/lib/org-profile'

import { filesDocHref } from '@/lib/files/files-object'

type LinkJob = {
  id: string
   installation_agreement?: { pdf_url: string | null; status: string; agreement_type?: string | null; agreement_name?: string } | null
  roof_report?: { id: string; pdf_generated_at: string | null } | null
  sold_scope?: unknown
  /** The server's `loadJobRoofWork` answer. */
  roof_work?: boolean
}

/** The Files tab's "Related": the documents people open all day, one tap each. The one home for these links. */
export default function JobQuickLinks({ job, orgProfile = null, children }: { job: LinkJob; orgProfile?: ClientOrgProfile | null; children?: React.ReactNode }) {
  // The job page passes its server-resolved profile so the first paint says the company's word, not roofing's.
  const rw = useRoofingWord(orgProfile)
  const row = 'flex min-h-[44px] items-center justify-between rounded-lg px-3 text-sm font-medium text-[#2c2c2a] hover:bg-gray-50'
  const agreement = job.installation_agreement?.status === 'completed' ? job.installation_agreement : null
  const extra = Children.toArray(children)
  if (!(job.sold_scope && job.roof_work) && !agreement && !job.roof_report?.pdf_generated_at && extra.length === 0) return null
  return (
    <nav aria-label="Job documents" data-testid="job-related" className="rounded-xl border bg-white p-2 shadow-sm empty:hidden">
      <h2 className="px-3 pb-1 pt-2 text-lg font-semibold text-[#2c2c2a]">Related</h2>
      {job.sold_scope && job.roof_work ? (
        <a className={row} href={`/api/ops/jobs/${job.id}/material-order/pdf`} target="_blank" rel="noopener noreferrer">Supplier order sheet <span aria-hidden>↗</span></a>
      ) : null}
      {agreement?.pdf_url ? (
        <a className={row} href={filesDocHref(null, agreement.pdf_url) ?? undefined} target="_blank" rel="noopener noreferrer">
          {agreementTitleInLabel(agreement.agreement_type, agreement.agreement_name)} <span aria-hidden>↗</span>
        </a>
      ) : agreement ? (
        <p className="flex min-h-[44px] items-center px-3 text-sm text-ink">PDF generating...</p>
      ) : null}
      {job.roof_report?.pdf_generated_at ? (
        <a className={row} href={`/api/inspection-reports/${job.roof_report.id}/pdf?redirect=1`} target="_blank" rel="noopener noreferrer">{rw('Roof report', 'Report')} <span aria-hidden>↗</span></a>
      ) : null}
      {extra}
    </nav>
  )
}
