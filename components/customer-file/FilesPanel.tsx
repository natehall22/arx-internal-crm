'use client'

import SendFormButton from '@/components/signing/SendFormButton'
import JobFileWorkspaceCard from '@/components/ops/JobFileWorkspaceCard'

/** Files tab: the existing job file workspace (documents, photos, cost attachments) on the job's deal. */
export default function FilesPanel(props: { jobId: string; userRole: string; canSeeFinancials: boolean; canAddCostFiles: boolean; jobStatus: string; customerEmail: string | null; claimEvidence?: boolean; sendForm?: { customerId: string; opportunityId: string; name: string | null; email: string | null } | null }) {
  return (
    <>
      {props.sendForm ? (
        <div className="flex justify-end">
          <SendFormButton customerId={props.sendForm.customerId} opportunityId={props.sendForm.opportunityId} name={props.sendForm.name} email={props.sendForm.email} />
        </div>
      ) : null}
    <JobFileWorkspaceCard
      jobId={props.jobId}
      userRole={props.userRole}
      canSeeJobFinancialAmounts={props.canSeeFinancials}
      canAddCostFiles={props.canAddCostFiles}
      jobStatus={props.jobStatus}
      customerEmail={props.customerEmail}
      claimEvidence={props.claimEvidence}
    />
    </>
  )
}
