import Link from 'next/link'
import { mayQuote } from '@/lib/customer-file/quote-href'
import { quoteBuilderHref } from '@/lib/quotes/package-quote'
import { revalidatePath } from 'next/cache'

import ContractUpload from '@/components/ContractUpload'
import ContractListItem from '@/components/contracts/ContractListItem'
import { withAgreementNames } from '@/lib/contracts/agreement-names'
import DeleteProposalButton from '@/components/opportunities/DeleteProposalButton'
import RemindButton from '@/components/reminders/RemindButton'
import ReferredByPicker from '@/components/referral-partners/ReferredByPicker'
import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle, StatusPill } from '@/components/ui'
import { requireAuth } from '@/lib/auth'
import CreateAddOnOpportunityButton from '@/components/customers/CreateAddOnOpportunityButton'
import DealInspectionActions from '@/components/opportunities/DealInspectionActions'
import { dealInspectionState, missingInspectionBasics } from '@/lib/deal-inspection-schedule'
import { userHasSchedulingCreate } from '@/lib/scheduling-create-permission'
import { bookVisitHref } from '@/lib/appointment-outcome'
import { unbookedNextVisit } from '@/lib/close-visit'
import { formatDateTimeInTimezone, orgTimeZone, timeZoneLabel, ymdInZone } from '@/lib/timezone'
import { maySendForms } from '@/lib/signing/access'
import AgreementFormLine from '@/components/signing/AgreementFormLine'
import { loadAgreementForms } from '@/lib/signing/agreement-form-db'
import { loadHasSaleFlow } from '@/lib/signing/sale-flow'
import { sendFormHref } from '@/lib/signing/send-form-href'
import { workStepLink } from '@/lib/customer-file/next-step'
import { loadFile } from '@/lib/customer-file/load'
import { approvedNoJobStep, quoteSent, quoteWaits, saleIsByApproval, sentQuoteLine, visitDone, visitSkipped } from '@/lib/customer-file/stage'
import { lastLinkSends } from '@/lib/quotes/last-sent'
import { loadInspectionVisits } from '@/lib/customer-file/visit'
import { formatDate, formatMoney } from '@/lib/format'
import { getOrgFeatures } from '@/lib/org-features-server'
import { loadOrgProfile, outcomeLabel, pageHidden, t } from '@/lib/org-profile'
import { markOpportunityLost } from '@/lib/opportunity-lost'
import { assignedToLabel, canSetReferredBy, getPartnerAccess, type ReferralPartnerRow } from '@/lib/referral-partners'
import { creditLaneWords, dealCreditIds } from '@/lib/sale-credit-words'
import { createServiceClient } from '@/lib/supabase/service'

/**
 * Customer File → Sales tab for companies that are not roofing: the deal's people, the estimate-visit step, quotes and
 * agreements in the same cards as the Overview. Roofing keeps the opportunity page (app/opportunities/[id]/OpportunityView.tsx,
 * its roof sections) — see TabBody. Pieces are the existing ones (ReferredByPicker, DeleteProposalButton, ContractListItem,
 * the one `markOpportunityLost` writer); the next-step line is a short version of the opportunity page's (Known Redundancy).
 */
export default async function SalesTab({ customerId, dealId }: { customerId: string; dealId: string }) {
  const ctx = await loadFile(customerId, dealId)
  const { profile, authUser } = await requireAuth()
  const admin = createServiceClient()
  const orgId = ctx.viewer.orgId
  const [orgProfile, features] = await Promise.all([loadOrgProfile(admin, orgId), getOrgFeatures(orgId)])
  // Agreements/forms are sent from /signing only by someone maySendForms allows; a company with a sale flow calls it a form.
  const [canSendForm, saleFlow] = await Promise.all([maySendForms(admin, orgId, { id: authUser.id, role: profile.role, custom_role_id: profile.custom_role_id }), loadHasSaleFlow(admin, orgId)])
  const agreementForms = await loadAgreementForms(admin, { ...profile, id: authUser.id }, { opportunityId: dealId })
  const lane = creditLaneWords(features.canvassing)
  const inspWord = t(orgProfile, 'inspection')
  const propWord = t(orgProfile, 'proposal')
  const lower = (s: string) => s.toLowerCase()

  const [{ data: opp, error: oppError }, { data: proposals }, { data: contracts }] = await Promise.all([
    admin.from('opportunities').select('id, status, project_type, owner_user_id, setter_user_id, lead_id, address_text, inspection_outcome, inspection_outcome_at, referral_partner_id').eq('id', dealId).eq('org_id', orgId).maybeSingle(),
    admin.from('proposals').select('id, proposal_number, title, status, total, created_at, created_by, sent_at, accepted_at').eq('opportunity_id', dealId).eq('org_id', orgId).order('created_at', { ascending: false }),
    admin.from('order_form_contracts').select('id, status, customer_signed_at, pdf_url, created_at, agreement_type').eq('opportunity_id', dealId).eq('org_id', orgId).order('created_at', { ascending: false }),
  ])
  if (oppError) console.error('[sales-tab] deal read failed', oppError)
  if (!opp) return <p className="text-ink-muted">{oppError ? 'Couldn’t load this deal. Refresh to try again.' : 'Deal not found.'}</p>

  // The lead's own details when the deal has one (that is what the scheduler books on), else the customer's.
  const { data: dealLead } = opp.lead_id ? await admin.from('leads').select('homeowner_name, phone, address_text, closer_user_id, owner_user_id').eq('id', opp.lead_id).eq('org_id', orgId).maybeSingle() : { data: null }
  const { closerId, setterId } = dealCreditIds(orgProfile.id, opp, dealLead)
  const ids = [closerId, setterId].filter(Boolean) as string[]
  const { data: people } = ids.length ? await admin.from('users').select('id, full_name').in('id', ids).eq('org_id', orgId) : { data: [] as Array<{ id: string; full_name: string | null }> }
  const nameOf = (id: string | null) => (people ?? []).find((p) => p.id === id)?.full_name || '—'

  let referredBy: { id: string; name: string; assigned_to: string } | null = null
  if (opp.referral_partner_id) {
    const { data: partner } = await admin
      .from('referral_partners')
      .select('id, name, status, assignee:users!referral_partners_assigned_user_id_fkey(id, full_name)')
      .eq('id', opp.referral_partner_id)
      .eq('org_id', orgId)
      .maybeSingle()
    if (partner) referredBy = { id: partner.id, name: partner.name, assigned_to: assignedToLabel(partner as unknown as Pick<ReferralPartnerRow, 'status' | 'assignee'>) }
  }
  const showReferredBy = !pageHidden(orgProfile, '/referral-partners') || referredBy

  const open = opp.status !== 'lost' && opp.status !== 'won'
  const list = proposals ?? []
  const lastSends = await lastLinkSends(admin, orgId, list.filter((p) => quoteWaits(p, opp.status)).map((p) => p.id))
  const base = `/c/${customerId}/d/${dealId}`
  // The file's Records list already has these; the cards here are only for what it cannot do.
  const quotesListed = mayQuote(ctx.tabs, ctx.viewer)
  const named = await withAgreementNames(admin, orgId, contracts ?? [])
  const signed = ctx.tabs.includes('files') ? named.filter((c) => c.status === 'completed' && c.pdf_url) : []
  const toDo = named.filter((c) => !signed.includes(c))
  // The quote builder link only for people who may quote (`mayQuote`: field roles refused first), through the one URL helper.
  const builderUrl = mayQuote(ctx.tabs, ctx.viewer) ? quoteBuilderHref({ opportunityId: dealId, customerName: ctx.customer.name, customerAddress: opp.address_text }) : null
  // Same answer as the progress stepper (visitDone): a deal with a quote, a signed contract or a job is past the visit.
  const visits = await loadInspectionVisits(admin, orgId, dealId)
  const visit = { outcome: opp.inspection_outcome, hasProposal: list.length > 0, signed: (contracts ?? []).some((c) => c.status === 'completed'), hasJob: !!ctx.job, appointmentCompleted: visits.completed }
  const visited = visitDone(visit)
  const skipped = visitSkipped({ ...visit, appointmentBooked: visits.booked })
  const [{ data: activeInspections }, { data: orgTz }, canSchedule] = await Promise.all([
    admin.from('scheduled_appointments').select('id, scheduled_for, status, appointment_type').eq('opportunity_id', dealId).eq('org_id', orgId).eq('appointment_type', 'inspection').in('status', ['scheduled', 'confirmed']),
    admin.from('orgs').select('timezone, settings').eq('id', orgId).maybeSingle(),
    userHasSchedulingCreate(admin, profile.id, profile),
  ])
  const booking = dealInspectionState(activeInspections)
  const bookedSlot = booking.kind === 'booked' ? booking : null
  const zone = orgTimeZone(orgTz?.timezone)
  const missingBasics = missingInspectionBasics({ name: dealLead?.homeowner_name || ctx.customer.name, phone: dealLead?.phone || ctx.customer.phone, address: opp.address_text || dealLead?.address_text || ctx.customer.address_text })
  const blockedReason = missingBasics.length > 0 ? `Save ${missingBasics.join(', ')} before scheduling.` : null
  const visitUrl = ctx.deal.lead_id ? `/appointments/feedback?lead_id=${ctx.deal.lead_id}` : null

  const work = workStepLink({ hasJobTab: ctx.tabs.includes('job'), jobStatus: ctx.job?.status ?? null, base, boardWord: t(orgProfile, 'jobBoard') })
  // Next step (short version of the opportunity page's): visit → quote → work. Waiting on the customer is said by the stepper and the quote's own line.
  let step: { title: string; body: string; href?: string; label?: string; actions?: React.ReactNode } | null = null
  // Approved with no job: the board has nothing to show, so this card never sends anyone there.
  if (ctx.approvedNoJob && opp.status !== 'lost') step = approvedNoJobStep(ctx.approvedNoJob, propWord)
  else if (opp.status === 'won') step = work.kind === 'cancelled'
    ? { title: 'Job cancelled', body: 'This job was cancelled, so there is nothing to schedule.' }
    : { title: 'Won', body: work.kind === 'job' ? 'Schedule the work on the job.' : `Schedule the work from the ${lower(t(orgProfile, 'jobBoard'))}.`, href: work.href, label: work.label }
  else if (opp.status === 'lost') step = { title: 'Marked as lost', body: 'You can reopen this if the customer comes back.' }
  // Not visited yet and a visit form to log it on (the deal has a lead): schedule it here, or log what was found. A deal with no lead has no
  // visit form, so it goes on to the quote — but it can still book its visit from this card (the booking makes the deal its lead).
  else if (!visited && visitUrl) step = {
    title: bookedSlot ? `${inspWord} scheduled` : `${inspWord} needed`,
    body: `Do the ${lower(inspWord)} and log what you found.`,
    actions: <DealInspectionActions dealId={dealId} stepWord={lower(inspWord)} bookedLabel={bookedSlot ? `${formatDateTimeInTimezone(bookedSlot.slot.scheduled_for, zone)} ${timeZoneLabel(zone)}` : null} overdue={bookedSlot?.overdue} canSchedule={canSchedule} blockedReason={blockedReason} submitHref={visitUrl} submitLabel={`Log the ${lower(inspWord)}`} rescheduleHref={bookedSlot ? `/appointments?reschedule=${bookedSlot.slot.id}` : null} />,
  }
  else if (list.length === 0) step = { title: `Build the ${lower(propWord)}`, body: opp.inspection_outcome ? `The ${lower(inspWord)} is done.` : 'Build it and send it to the customer.', ...(builderUrl ? { href: builderUrl, label: `Build the ${lower(propWord)}` } : {}), ...(!visited && !visitUrl && canSchedule ? { actions: <DealInspectionActions dealId={dealId} stepWord={lower(inspWord)} bookedLabel={bookedSlot ? `${formatDateTimeInTimezone(bookedSlot.slot.scheduled_for, zone)} ${timeZoneLabel(zone)}` : null} overdue={bookedSlot?.overdue} canSchedule blockedReason={blockedReason} submitHref={null} submitLabel="" rescheduleHref={bookedSlot ? `/appointments?reschedule=${bookedSlot.slot.id}` : null} /> } : {}) }
  else if (!list.some((p) => p.status === 'accepted')) step = null // the header's next step and the quote's own line say where it stands
  else step = work.kind === 'cancelled' ? { title: 'Job cancelled', body: 'This job was cancelled, so there is nothing to schedule.' } : { title: `${propWord} approved`, body: 'Schedule the work.', href: work.href, label: work.label }

  // The last visit was answered "going back" and nothing is booked: said on its own card, beside whatever comes next.
  const unbooked = open && !(contracts ?? []).some((c) => c.status !== 'voided') ? await unbookedNextVisit(admin, { orgId, opportunityId: dealId, inspectionOutcome: opp.inspection_outcome, inspectionOutcomeAt: opp.inspection_outcome_at, closeOutcomes: orgTz?.settings?.close_outcomes }) : null

  const lostAction = async () => {
    'use server'
    await markOpportunityLost(dealId, opp.lead_id ?? null)
    revalidatePath(base)
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Deal</CardTitle>
          <StatusPill domain="opportunity" value={opp.status} />
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-[8rem_1fr] gap-y-2 text-ui-base text-ink">
            <dt className="text-ink-muted">{lane.closer}</dt><dd>{nameOf(closerId)}</dd>
            {(lane.showSetter || setterId) && (<><dt className="text-ink-muted">Set by</dt><dd>{nameOf(setterId)}</dd></>)}
            {opp.project_type && opp.project_type !== 'roofing' && opp.project_type !== 'other' && (<><dt className="text-ink-muted">Type</dt><dd className="capitalize">{opp.project_type}</dd></>)}
            <dt className="text-ink-muted">{inspWord}</dt>
            <dd>{opp.inspection_outcome ? outcomeLabel(orgProfile, opp.inspection_outcome, opp.inspection_outcome.replace(/_/g, ' ').replace(/^./, (c: string) => c.toUpperCase())) : skipped ? 'None recorded' : visited ? 'Done' : 'Not done yet'}</dd>
          </dl>
          <div className="mt-3"><RemindButton target={{ customerId }} /></div>
          {showReferredBy && (
            <div className="mt-3">
              <ReferredByPicker opportunityId={dealId} current={referredBy} canEdit={canSetReferredBy(profile.role, await getPartnerAccess(admin, authUser.id, profile))} />
            </div>
          )}
          {open && (
            <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-surface-line pt-3">
              {open && (
                <form action={lostAction}>
                  <button type="submit" className="inline-flex min-h-tap items-center rounded-ui border border-surface-line px-4 text-ui-sm font-semibold text-ink hover:bg-surface-sunken">Mark as lost</button>
                </form>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* A step that only opens or builds a quote is the header's next step and the card below: no second copy. */}
      {/* Saved signed contract, no job: finished here (the header's "Create the job" lands on it). */}
      {ctx.upload?.mayFinish ? (
        // data-fix: the Needs you row "signed contract waiting" lands here, as on the roofing deal page.
        <div data-fix={`contract:${dealId}`} className="scroll-mt-20">
          <ContractUpload opportunityId={dealId} unfinished={ctx.upload.unfinished} waitingFile={ctx.upload.waitingFile} today={ymdInZone(new Date(), zone)} defaultPrice={Number(list.find((p) => p.status === 'accepted')?.total) || null} />
        </div>
      ) : null}
      {unbooked ? (
        <Card>
          <CardHeader><CardTitle>Next visit not booked yet</CardTitle></CardHeader>
          <CardContent>
            <p className="mt-1 text-ink-muted">The last visit ended with a plan to go back.</p>
            <Link href={bookVisitHref(dealId, unbooked.visitId)} className={buttonVariants({ variant: 'primary', className: 'mt-3' })}>Book the visit</Link>
          </CardContent>
        </Card>
      ) : null}
      {step && !(!step.actions && step.href?.startsWith('/proposals')) && (
        <Card>
          <CardHeader><CardTitle>{step.title}</CardTitle></CardHeader>
          <CardContent>
            <p className="mt-1 text-ink-muted">{step.body}</p>
            {step.actions}
            {step.href && <Link href={step.href} className={buttonVariants({ variant: 'secondary', className: 'mt-3' })}>{step.label}</Link>}
          </CardContent>
        </Card>
      )}

      {quotesListed ? null : (
        <Card>
          <CardHeader>
            <CardTitle>{`${propWord}s`}</CardTitle>
            {!builderUrl ? null : ctx.newWork ? (
              ctx.newWork.mayStart ? <CreateAddOnOpportunityButton customerId={ctx.customer.id} customerName={ctx.customer.name} inline quoteLabel={`New ${lower(propWord)} for more work`} /> : null
            ) : <Link href={builderUrl} className={buttonVariants({ variant: 'secondary' })}>{`Build the ${lower(propWord)}`}</Link>}
          </CardHeader>
          <CardContent>
            {list.length === 0 ? (
              <p className="text-ink-muted">{`No ${lower(propWord)}s yet.`}</p>
            ) : (
              <ul className="divide-y divide-surface-line">
                {list.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-3 py-2">
                    <Link href={`/proposals/${p.id}`} className="flex min-h-tap min-w-0 flex-1 flex-col justify-center text-ink">
                      <span className="font-medium">{p.proposal_number} · {p.title || `Untitled ${lower(propWord)}`}</span>
                      <span className="text-ui-sm text-ink-muted">
                        {quoteWaits(p, opp.status) ? sentQuoteLine(quoteSent(p.sent_at, lastSends.get(p.id), zone), saleIsByApproval(orgProfile)) : (
                          <>
                            <span className="capitalize">{p.status}</span> · {formatDate(p.created_at ? ymdInZone(new Date(p.created_at), zone) : null)}
                            {features.quoteApproval && open && p.status === 'draft' ? ' · open to send for approval' : ''}
                          </>
                        )}
                      </span>
                      {/* A sent quote is opened here; sending it again is on the quote's own page. */}
                      {quoteWaits(p, opp.status) ? <span className={buttonVariants({ variant: 'secondary', className: 'mt-1 self-start' })}>Open</span> : null}
                    </Link>
                    <span className="shrink-0 font-semibold text-ink">{formatMoney(p.total || 0)}</span>
                    <DeleteProposalButton proposalId={p.id} proposalNumber={p.proposal_number} status={p.status} createdBy={p.created_by} currentUserId={profile.id} userRole={profile.role} />
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      )}

      <div id="contract-section" className="scroll-mt-20">
      <Card>
        <CardHeader>
          <CardTitle>Agreements</CardTitle>
          {canSendForm && <Link href={sendFormHref({ customerId, opportunityId: dealId, name: ctx.customer.name, email: ctx.customer.email })} className="inline-flex min-h-tap items-center rounded-ui border border-surface-line px-4 text-ui-sm font-semibold text-ink">{saleFlow ? 'Send a form' : 'Send an agreement'}</Link>}
        </CardHeader>
        <CardContent className="space-y-3">
          {agreementForms.map((v) => <AgreementFormLine key={v.quoteId} view={v} showQuote={agreementForms.length > 1} />)}
          {named.length === 0 ? <p className="text-ink-muted">No agreements yet.</p> : null}
          {toDo.map((c) => <ContractListItem key={c.id} contract={c as never} />)}
          {signed.length > 0 ? (
            <details>
              <summary className="flex min-h-tap cursor-pointer items-center text-ui-sm font-semibold text-ink">Signing records and certificates ({signed.length})</summary>
              <div className="space-y-3">{signed.map((c) => <ContractListItem key={c.id} contract={c as never} />)}</div>
            </details>
          ) : null}
        </CardContent>
      </Card>
      </div>
    </div>
  )
}
