'use client'

import Link from 'next/link'

import Nav from '@/components/Nav'
import FileHeader from '@/components/customer-file/FileHeader'
import QuickActionBox from '@/components/customer-file/QuickActionBox'
import JobDetailClient from '@/app/ops/jobs/[id]/JobDetailClient'
import { HARNESS_FILE_CTX, HARNESS_JOB_0037 } from '@/e2e/fixtures'
import { clientOrgProfile, resolveOrgProfile } from '@/lib/org-profile'

/**
 * The tabbed job page with one job in each state (?s=), on its own or inside the Customer File's header (?embed=1, where
 * people really open it: the header card is the job's header). The header's next step and Owed follow the state;
 * ?next=complete gives "Mark done", ?next=collect "Mark collected". ?follow=1 adds a Next link to this same page on another tab.
 */
const STATES: Record<string, Record<string, unknown>> = {
  sold: { status: 'sold', materials_status: 'not_ordered', materials_ordered_at: null, scheduled_date: null, permit_required: true, permit_status: 'pending' },
  scheduled: {},
  held: { status: 'on_hold' },
  unpaid: { status: 'complete', completed_at: '2026-10-21T20:00:00Z' },
  paid: { status: 'collected', completed_at: '2026-10-21T20:00:00Z', collected_cents: 1632500 },
  lot: { opportunity_id: null, project_id: null, project: null, installation_agreement: null, roof_report: null },
  cancelled: { status: 'cancelled', cancelled_at: '2026-10-12T12:00:00Z', cancellation_reason: 'financing_denied' },
  // The $512,000 house of e2e/funding-fixtures.ts, so the header and Funding agree. ?big=1 = seven-digit money, for the fit test.
  build: { status: 'in_progress', sale_amount: 512000, roof_work: false, roof_report: null },
}

/** What the server would give the file header for each state (lib/customer-file/job-next.ts). */
const NEXT: Record<string, Record<string, unknown> | null> = {
  sold: { label: 'Order materials', tab: 'job', jobTab: 'materials' },
  scheduled: null,
  held: { label: 'Resume the job', tab: 'job', act: 'resume' },
  build: { label: 'Mark installed', tab: 'job', act: 'complete' },
  unpaid: { label: 'Collect payment', tab: 'money' },
  paid: null,
  lot: null,
  cancelled: null,
}

const changeOrder = (id: string, status: string, from: number, to: number) => ({ id, co_number: id.toUpperCase(), status, signed_at: status === 'completed' ? '2026-10-03T12:00:00Z' : '', original_amount: from, updated_total: to, pdf_url: null, pdf_storage_path: null, signing_token: null, customer_signed_at: null })

export default function JobTabsSample({ q }: { q: Record<string, string | undefined> }) {
  const s = q.s && STATES[q.s] ? q.s : 'scheduled'
  const builder = s === 'build'
  const org = resolveOrgProfile(builder ? { profile: { id: 'home_builder' } } : {})
  const big = builder && q.big === '1'
  const job = { ...HARNESS_JOB_0037, ...STATES[s], ...(big ? { sale_amount: 1450000 } : {}) }
  const price = job.sale_amount as number
  const embedded = q.embed === '1'
  const next = q.next === 'complete' ? { label: 'Mark done', tab: 'job', act: 'complete' } : q.next === 'collect' ? { label: 'Mark collected', tab: 'job', act: 'collect' } : NEXT[s]
  const sale = builder ? price * 100 : 1632500
  const got = builder ? (big ? 64500000 : 28150000) : s === 'paid' ? 1632500 : s === 'sold' ? 0 : 163250
  const money = q.money === '0' ? null : { label: 'Owed', owedCents: s === 'cancelled' ? 0 : sale - got, paidCents: got, totalCents: sale, closedShortCents: 0, due: '', invoiceId: null, owingJobId: job.id }
  const page = (
    <JobDetailClient
      key={s}
      embedded={embedded}
      fileHeader={embedded ? { next: next as never } : undefined}
      quickSlot={embedded ? <QuickActionBox remindTarget={{ jobId: job.id, customerId: 'c1' }} canSendForm={false} canNote /> : undefined}
      notesSlot={embedded ? <p className="text-ui-base text-ink">Conversation</p> : undefined}
      initialTab={q.tab ?? null}
      initialJob={job as never}
      orgProfile={clientOrgProfile(org)}
      orgFeatures={builder ? { ...org.features, projectTools: true } : q.bills === '1' ? { ...org.features, tradeBills: true } : org.features}
      lotJob={s === 'lot' ? { community: 'Oak Ridge', customerId: 'c1', agreement: { state: 'signed', signedYmd: '2026-11-30', requestId: 'r1' }, sendHref: null, po: 'PO-7781', poRequired: true, stage: null, stageIndex: null, lotLine: null } : null}
      lotLabel={s === 'lot' ? 'Lot 18' : null}
      paymentMethod="cash"
      userRole="admin"
      canViewReportFinancials
      canViewProfitability
      canDeleteProductionJob={false}
      canCancelJob
      canEditJobs
      canViewJobBilling={q.money !== '0'}
      canEditPayrollAttribution
      canEditFinancialSource={false}
      isSuperAdmin
      financialSourceProposalOptions={[]}
      changeOrdersSection={{ projectId: 'p1', projectAddress: '12 Elm Street', customerName: 'Pat Customer', customerEmail: 'pat@example.test', originalContractAmount: builder ? price - 12000 : price, originalContractDate: '2026-10-01', originalContractId: 'k1', paymentMethod: 'cash', amountCollected: 1632.5, jobId: job.id, repName: 'Dana', changeOrders: builder ? [changeOrder('co-1', 'completed', price - 12000, price), changeOrder('co-2', 'sent', price, price + 3500)] : [] }}
    />
  )
  if (q.follow) {
    return (
      <>
        <Link href={`/dev-harness/job-tabs?s=${s}&follow=1&tab=materials`}>Harness link to materials</Link>
        {page}
      </>
    )
  }
  if (!embedded) return page
  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <FileHeader ctx={{ ...HARNESS_FILE_CTX, pinned: [], deals: [HARNESS_FILE_CTX.deals[0]], job: { ...HARNESS_FILE_CTX.job, id: job.id, job_number: job.job_number, status: job.status }, next } as never} money={money as never} canSendForSignature canEditCustomer />
      <div className="mx-auto max-w-7xl px-4 pb-28 pt-3 sm:pt-4 lg:pb-4">
        <main className="min-w-0"><div id="sec-job">{page}</div></main>
      </div>
    </div>
  )
}
