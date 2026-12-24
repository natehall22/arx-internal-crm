import Link from 'next/link'
import { notFound } from 'next/navigation'

import { CustomerDocuments, CustomerRecords } from '@/components/customer-file/CustomerRecords'
import { resolveCustomerAccess } from '@/lib/customer-file/customer-access'
import CustomerCards from '@/components/customer-file/CustomerCards'
import FilesPanel from '@/components/customer-file/FilesPanel'
import MoneyCards from '@/components/customer-file/MoneyCards'
import ThreadPanel from '@/components/customer-file/ThreadPanel'
import ContractListItem from '@/components/contracts/ContractListItem'
import { withAgreementNames } from '@/lib/contracts/agreement-names'
import { Card, CardContent, CardHeader, CardTitle, StatusPill } from '@/components/ui'
import JobView from '@/app/ops/jobs/[id]/JobView'
import SalesTab from '@/components/customer-file/SalesTab'
import { loadOrgProfile } from '@/lib/org-profile'
import OpportunityView from '@/app/opportunities/[id]/OpportunityView'
import CheckupBooking from '@/components/checkups/CheckupBooking'
import { loadCheckupBookingContext, loadCheckups } from '@/lib/checkups'
import { windowLabel } from '@/lib/checkup-booking'
import { formatDate } from '@/lib/format'
import { isFileTab, type FileTab } from '@/lib/customer-file/access'
import { proposalCountLabel } from '@/lib/customer-file/stage'
import { loadFile } from '@/lib/customer-file/load'
import { loadBuilderState } from '@/lib/customer-file/builder-state'
import { loadCustomerExtrasOnce } from '@/lib/customer-file/customer-extras'
import { requireAuth } from '@/lib/auth'
import { maySendForms } from '@/lib/signing/access'
import { createServiceClient } from '@/lib/supabase/service'
import { HEALTH_RESULT_STYLE } from '@/lib/health-result'
import { seesCompanyJobBoard } from '@/lib/threads/visibility'

/** One tab's content. Each tab is its own route, so only the active one runs its queries. */
export default async function TabBody({ customerId, dealId, tab, jobTab = null }: { customerId: string; dealId: string; tab: string; jobTab?: string | null }) {
  if (!isFileTab(tab)) notFound()
  const ctx = await loadFile(customerId, dealId)
  if (!ctx.tabs.includes(tab)) notFound()
  const t: FileTab = tab

  switch (t) {
    case 'overview':
      return <Overview customerId={customerId} dealId={dealId} />
    case 'sales':
      // Roofing keeps the opportunity page (its roof sections), re-shelled (no second Nav). Every other company — and anyone
      // who may see pricing — gets the Overview-style Sales cards; pricing-barred / setter-like viewers keep the page (it
      // already hides sales documents from them).
      if (!ctx.viewer.pricingBarred && !ctx.viewer.setterLike && (await loadOrgProfile(createServiceClient(), ctx.viewer.orgId)).id !== 'roofing') {
        return <SalesTab customerId={customerId} dealId={dealId} />
      }
      return <OpportunityView params={{ id: dealId }} embedded />
    case 'job':
      return ctx.job ? (
        <JobView
          params={{ id: ctx.job.id }}
          embedded
          initialTab={jobTab}
          notesSlot={<ThreadPanel customerId={customerId} dealId={dealId} variant="page" surface="job" />}
        />
      ) : notFound()
    case 'money':
      return ctx.job ? (
        <MoneyCards jobId={ctx.job.id} customerId={customerId} saleAmount={ctx.job.sale_amount} jobSource={null} customerEmail={ctx.customer.email} canBill={ctx.canViewJobBilling} payrollSentAt={ctx.job.payroll_sent_at} />
      ) : notFound()
    case 'files':
      return <Files customerId={customerId} dealId={dealId} />
    case 'notes':
      return notFound() // Notes are the timeline (rail / Notes block), not a section
  }
}

async function Overview({ customerId, dealId }: { customerId: string; dealId: string }) {
  const ctx = await loadFile(customerId, dealId)
  const base = `/c/${customerId}/d/${dealId}`
  const { job, deal, customer } = ctx
  // Checkups are job-side: only people with the job board see them (field roles never do).
  const admin = createServiceClient()
  const [checkups, extras] = await Promise.all([
    seesCompanyJobBoard(ctx.viewer) // the customer's checkups span every job on it: company-wide job board only
      ? loadCheckups(admin, ctx.viewer.orgId, { customerId: customer.id }).catch(() => null)
      : Promise.resolve(null),
    // The customer's own records: properties and the company's custom fields (lib/customer-file/customer-extras.ts).
    loadCustomerExtrasOnce(admin, ctx.viewer, customer.id).catch(() => null),
  ])
  const bookingCtx = checkups && checkups.some((c) => c.kind === 'inspection' && (c.status === 'due' || c.status === 'booked')) ? await loadCheckupBookingContext(admin, ctx.viewer.orgId).catch(() => null) : null
  const access = extras?.access ?? (await resolveCustomerAccess(admin, ctx.viewer, customer.id).catch(() => null))
  // A builder (lib/builder-customer.ts): the Properties / Developments card leads the Overview.
  const builder = !!(await loadBuilderState(ctx.viewer, customer.id, ctx.category).catch(() => null))
  return (
    <div className="space-y-4">
      {builder && extras && <CustomerRecords customerId={customer.id} extras={extras} opportunityId={dealId} builder hideAddLots />}
      <Card>
        <CardHeader><CardTitle>This deal</CardTitle><StatusPill domain="opportunity" value={deal.status} /></CardHeader>
        <CardContent>
          <dl className="grid grid-cols-[8rem_1fr] gap-y-2 text-ui-base text-ink">
            <dt className="text-ink-muted">Address</dt>
            <dd>
              {deal.address_text || customer.address_text || '—'}
              {deal.address_text && customer.address_text && deal.address_text.trim().replace(/\s+/g, ' ').toLowerCase() !== customer.address_text.trim().replace(/\s+/g, ' ').toLowerCase() && (
                <span className="mt-1 block text-ui-sm text-ink-muted">Deal address differs from the customer’s ({customer.address_text}).</span>
              )}
            </dd>
            <dt className="text-ink-muted">Proposals</dt><dd>{ctx.proposalCount > 0 && ctx.tabs.includes('sales') ? <Link href={`${base}/sales`} className="font-semibold text-brand-800 underline">{proposalCountLabel(ctx.proposalCount, ctx.acceptedProposalCount, ctx.signedContract, ctx.declinedProposalCount)}</Link> : ctx.proposalCount}</dd>
            <dt className="text-ink-muted">Contract</dt><dd>{ctx.approvedQuoteOnly ? 'Quote approved' : ctx.signedContract ? 'Signed' : 'Not signed'}</dd>
          </dl>
        </CardContent>
      </Card>

      {job && (
        <Card>
          <CardHeader><CardTitle>Job {job.job_number}</CardTitle><StatusPill domain="job" value={job.status} /></CardHeader>
          <CardContent>
            <dl className="grid grid-cols-[8rem_1fr] gap-y-2 text-ui-base text-ink">
              <dt className="text-ink-muted">Install date</dt><dd>{job.scheduled_date ? new Date(`${job.scheduled_date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : 'Not scheduled'}</dd>
              {job.materials_step !== false && (<><dt className="text-ink-muted">Materials</dt><dd>{job.materials_status || '—'}{job.materials_eta ? ` · ETA ${job.materials_eta}` : ''}</dd></>)}
            </dl>
            {ctx.tabs.includes('job') && <Link href={`${base}/job`} className="mt-3 inline-flex min-h-tap items-center text-ui-sm font-semibold text-brand-800 underline">Open the job ▸</Link>}
          </CardContent>
        </Card>
      )}

      {/* The customer's own cards — the same ones the no-deal customer page shows (components/customer-file/CustomerCards.tsx). */}
      {access && (
        <CustomerCards
          viewer={ctx.viewer}
          customer={customer}
          access={access}
          canViewJobBilling={ctx.canViewJobBilling}
          proposalWord={ctx.proposalWord}
          dealId={dealId}
          category={{ value: ctx.category, list: ctx.categories, canEdit: ctx.canEditCategory }}
        />
      )}

      {extras && !builder && <CustomerRecords customerId={customer.id} extras={extras} opportunityId={dealId} headerAdd />}

      {checkups && checkups.length > 0 && (
        <Card>
          <CardHeader><CardTitle>Checkups</CardTitle><Link href="/ops/checkups" className="text-ui-sm font-semibold text-brand-800 underline">All checkups ▸</Link></CardHeader>
          <CardContent>
            <ul className="divide-y divide-surface-line">
              {checkups.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-ui-base text-ink">
                  <span className="font-medium">{c.label}</span>
                  <span>
                    {c.status === 'done'
                      ? `Done ${c.done_at ? formatDate(c.done_at) : ''}${c.result ? ` · ${HEALTH_RESULT_STYLE[c.result].short}` : ''}`
                      : c.status === 'booked'
                        ? `Booked ${formatDate(c.booked_for)}${windowLabel(c.booked_start, c.booked_end) ? ` · ${windowLabel(c.booked_start, c.booked_end)}` : ''}`
                        : c.status === 'declined'
                          ? 'Customer declined'
                          : c.status === 'unreachable'
                            ? 'Couldn’t reach'
                            : `Due ${formatDate(c.due_on)}`}
                  </span>
                  {c.notes && <p className="w-full whitespace-pre-wrap text-ui-sm">{c.notes}</p>}
                  {seesCompanyJobBoard(ctx.viewer) && c.kind === 'inspection' && (c.status === 'due' || c.status === 'booked') && bookingCtx && (
                    <div className="w-full"><CheckupBooking c={c} people={bookingCtx.people} today={bookingCtx.today} tzLabel={bookingCtx.tzLabel} /></div>
                  )}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {ctx.deals.length > 1 && (
        <Card>
          <CardHeader><CardTitle>All deals</CardTitle></CardHeader>
          <CardContent>
            <ul className="space-y-1">
              {ctx.deals.map((d) => (
                <li key={d.id}><Link href={`/c/${customerId}/d/${d.id}`} className="inline-flex min-h-tap items-center text-ui-base text-brand-800 underline">{d.address_text || 'Deal'} · {new Date(d.created_at).getFullYear()}</Link></li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  )
}

async function Files({ customerId, dealId }: { customerId: string; dealId: string }) {
  const ctx = await loadFile(customerId, dealId)
  const admin = createServiceClient()
  // "Send a form": same permission as the header's More menu (layout.tsx).
  const { authUser, profile } = await requireAuth()
  const canSendForm = await maySendForms(admin, profile.org_id, { id: authUser.id, role: profile.role, custom_role_id: profile.custom_role_id })
  const { data: contracts } = await admin
    .from('order_form_contracts')
    .select('id, status, customer_signed_at, pdf_url, created_at, agreement_type')
    .eq('opportunity_id', dealId)
    .eq('org_id', ctx.viewer.orgId)
    .order('created_at', { ascending: false })
  const extras = await loadCustomerExtrasOnce(admin, ctx.viewer, customerId).catch(() => null)
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader><CardTitle>Contracts</CardTitle></CardHeader>
        <CardContent>
          {(contracts ?? []).length === 0 ? <p className="text-ui-base text-ink-muted">No contracts yet.</p> : (
            <div className="space-y-3">{(await withAgreementNames(admin, ctx.viewer.orgId, contracts)).map((c) => <ContractListItem key={c.id} contract={c as never} />)}</div>
          )}
        </CardContent>
      </Card>
      {extras && <CustomerDocuments customerId={customerId} orgId={ctx.viewer.orgId} extras={extras} />}
      {ctx.job && (
        <FilesPanel jobId={ctx.job.id} userRole={ctx.profile.role} canSeeFinancials={ctx.viewer.jobFinancials || ctx.viewer.ownerLike} jobStatus={ctx.job.status} customerEmail={ctx.customer.email} claimEvidence={ctx.job.job_source === 'insurance'} sendForm={canSendForm ? { customerId, opportunityId: dealId, name: ctx.customer.name, email: ctx.customer.email } : null} />
      )}
    </div>
  )
}
