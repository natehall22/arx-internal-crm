import { loadDrawsQueue } from '@/lib/funding/today'
import { BILLS_DUE_TITLE, loadBillsDueQueue } from '@/lib/trade-bills-today'
import type { SupabaseClient } from '@supabase/supabase-js'

import { canSeeAllReminders } from '@/lib/reminders'
import { resolveServicePlanAccess } from '@/lib/service-plans-access'
import { loadNeedsYouForViewer } from '@/lib/data-health'
import { hasFinancials, hasMoneyRecord, MONEY_RECORD_PERMISSION } from '@/lib/financials-access'
import { SALE_CREDIT_EDIT_ROLES } from '@/lib/deal-sale-credit'
import { canBillService } from '@/lib/service-billing-access'
import { canAccessJobBoardFromPermissionNames, isOrgSuperuserRoleSlug } from '@/lib/permissions'
import { loadOpenShiftsQueue } from '@/lib/time-tracking-db'
import { loadCommissionChangesWaitingQueue } from '@/lib/payroll-commission-change'
import { loadCustomerMessagesBlockedQueue } from '@/lib/customer-messages-db'
import { loadQuickBooksStuckQueue } from '@/lib/quickbooks/activity'
import { loadQuickBooksNeedsYouQueue } from '@/lib/quickbooks/connection'
import { loadPaymentReversalsQueue } from '@/lib/online-payments/summary'
import { isPayrollAdminRole } from '@/lib/payroll-admin-access'
import { categoryScopeOf, recordScopeOf } from '@/lib/category-scope'
import { formatCents, formatDateShort, formatDateWeekday } from '@/lib/format'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { quoteSent } from '@/lib/customer-file/stage'
import { lastLinkSends } from '@/lib/quotes/last-sent'
import { ymdInZone } from '@/lib/timezone'
import { listReminders } from '@/lib/reminders'
import { taskTimeLabel } from '@/lib/reminder-time'
import { invoiceDaysOverdue } from '@/lib/payment-terms'
import { daysBetweenYmd } from '@/lib/service-plans'
import { loadUnpaidInvoices } from '@/lib/service-billing-db'
import { orgDb } from '@/lib/supabase/org-db'
import { runTasksCapped } from '@/lib/capped-tasks'
import { todayKindFor, listUnsignedProposals, scopeQueues, insuranceClaimsFailedQueue, loadInsuranceClaimsQueue, loadRemindersQueue, loadAiChangesQueue, loadCloserQueues, loadCrewNotDoneQueue, loadContractsToFinishQueue, loadDoorCollectionsQueue, loadOpsQueues, loadOwnerExceptions, loadServiceVisitQueues, visibleVisitQueues, loadCarriedOverVisitsQueue, loadUnassignedVisitsQueue, loadFailedQueue, loadUnpaidInvoicesQueue, unpaidInvoicesFailedQueue, type Queue, type TodayKind } from '@/lib/today'
import { applyTodayProfile, loadOrgProfile } from '@/lib/org-profile'
import { leadsWaitingFailedQueue, loadLeadsWaitingQueue } from '@/lib/leads-waiting'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { isSuperAdmin } from '@/lib/super-admin'
import type { requireAuth } from '@/lib/auth'

type Profile = Awaited<ReturnType<typeof requireAuth>>['profile']

/** At most this many Today queue reads in flight per view (each may run a few of its own); the rest wait their turn. */
export const TODAY_QUEUE_CONCURRENCY = 6
/** The ONE answer to "may this person see invoice amounts?": reports:financials, or they invoice (money:record). Today and the Customer File strip both use it. */
export async function canSeeInvoiceMoney(admin: SupabaseClient, profile: Profile, perms: Perms): Promise<boolean> {
  return hasFinancials(perms) || (await canBillService(admin, profile)).bill
}

type Perms = Awaited<ReturnType<typeof resolveEffectivePermissionNames>>
type OrgProfile = Awaited<ReturnType<typeof loadOrgProfile>>

/**
 * Who is looking at Today: their permissions, the company's industry profile and their Today kind. Moved from app/today/page.tsx
 * (unchanged) so the AI connector's `what_needs_doing` decides the kind exactly as the page does.
 */
export async function resolveTodayViewer(admin: SupabaseClient, userId: string, profile: Profile): Promise<{ perms: Perms; orgProfile: OrgProfile; kind: TodayKind }> {
  // Permissions, the custom role's name and the company's industry profile depend only on who is signed in: one wait for all three.
  const customRoleId = (profile as { custom_role_id?: string | null }).custom_role_id
  const [perms, customRole, orgProfile] = await Promise.all([
    resolveEffectivePermissionNames(admin, userId, profile),
    customRoleId
      ? admin.from('custom_roles').select('name, display_name').eq('id', customRoleId).eq('org_id', profile.org_id).maybeSingle().then((r) => r.data)
      : Promise.resolve(null),
    // The company's industry profile (lib/org-profile.ts): feature switches + which Today cards, in what order, with what titles.
    loadOrgProfile(admin, profile.org_id),
  ])
  const kind = todayKindFor({ role: profile.role, customRoleName: (customRole?.name as string | null) ?? null, customRoleDisplayName: (customRole?.display_name as string | null) ?? null, isSuperuser: isOrgSuperuserRoleSlug(profile.role) || isSuperAdmin(profile), canJobBoard: canAccessJobBoardFromPermissionNames(perms) })
  return { perms, orgProfile, kind }
}

/**
 * Needs doing: the ONE place that decides which queues a person sees (Today's cards, and the Customer File strip).
 * This is the queue assembly that used to sit inline in app/today/page.tsx, moved unchanged (same loaders, same gates,
 * same order); the page now only renders it. design-main-pages.md 0.1.
 */
export async function loadTodayQueues(
  admin: SupabaseClient,
  profile: Profile,
  ctx: { kind: TodayKind; perms: Perms; orgProfile: OrgProfile },
  /** The "Fix it" check reads only the lists that can hold its row (queue ids); left out, all of them. */
  only?: ReadonlySet<string>
) {
  const { kind, perms, orgProfile } = ctx
  // Service-plan visits (only companies with the servicePlans switch on): ops and owners see today's crews + skips first.
  // Only ops / owners load the visit queues (Needs you, and Today's schedule reads visits itself).
  const visitsOn = kind !== 'setter' && orgProfile.features.servicePlans
  const visitCardsOn = kind === 'ops' || kind === 'owner'
  // Crew time clock: shifts the system stopped with no finish time (may be paying 0 h) — payroll admins (ops / owners).
  const clockOn = (kind === 'ops' || kind === 'owner') && isPayrollAdminRole(profile.role) && orgProfile.features.timeTracking
  // Every read below is independent of the others (each has its own gate and its own catch), so they run side by side, at most
  // TODAY_QUEUE_CONCURRENCY at a time (several people opening Today at 8am must not exhaust the database API's connection pool).
  // Only two reads wait on another: the unpaid / door-collections cards need the invoice-money answer, and the reminders need
  // "may make a visit"; those two answers start first, outside the cap. Same loaders, same gates, same catches as when they ran one
  // after another; the order of the cards is set by `queuesAll` below, never by which read finishes first.
  // Hourly billing: commission changes waiting to be paid (owners only — it is pay).
  const commissionWaitingT = kind === 'owner' && orgProfile.features.payroll ? () => loadCommissionChangesWaitingQueue(admin, profile.org_id).catch((e) => { console.error('today: commission changes failed', e); return null }) : null
  // Customer emails switched on but the company's name / email / postal address is missing: nothing goes out (owners fix it).
  const messagesBlockedT = kind === 'owner' && orgProfile.features.customerMessages ? () => loadCustomerMessagesBlockedQueue(admin, profile.org_id).catch((e) => { console.error('today: customer messages check failed', e); return null }) : null
  // The one unpaid card (job and service invoices): ops / owners see it; amounts only for people who invoice (money:record) or see financials.
  const invoicesOn = kind === 'ops' || kind === 'owner'
  const invoiceMoneyP: Promise<boolean> = invoicesOn ? canSeeInvoiceMoney(admin, profile, perms) : Promise.resolve(false)
  invoiceMoneyP.catch(() => undefined) // observed for real by the reads that wait on it
  const unpaidInvoicesT = invoicesOn ? () => invoiceMoneyP.then((money) => loadUnpaidInvoicesQueue(admin, profile.org_id, new Date(), { money }).catch((e) => { console.error('today: unpaid invoices failed', e); return unpaidInvoicesFailedQueue() })) : null
  // Cash / checks a crew took at the door, waiting for the office to confirm (money people only; companies with service plans).
  const doorCollectionsT = invoicesOn && orgProfile.features.servicePlans ? () => invoiceMoneyP.then((money) => (money ? loadDoorCollectionsQueue(admin, profile.org_id, { money: true }).catch((e) => { console.error('today: door collections failed', e); return null }) : null)) : null
  // Bank draws waiting too long, or approved and not billed (home builders on the funding plan; money people only).
  const drawsT = invoicesOn && orgProfile.features.fundingPlan ? () => invoiceMoneyP.then((money) => (money ? loadDrawsQueue(admin, profile.org_id).catch((e) => { console.error('today: bank draws failed', e); return loadFailedQueue('draws-waiting', 'Bank draws to follow up') }) : null)) : null
  // Vendor bills due (home builders with trade bills; money people only, and nobody whose money switch an owner turned off).
  const billsDueT = invoicesOn && !perms.denied?.has(MONEY_RECORD_PERMISSION) && orgProfile.features.tradeBills && orgProfile.features.jobCosts ? () => invoiceMoneyP.then((money) => (money ? loadBillsDueQueue(admin, profile.org_id).catch((e) => { console.error('today: bills due failed', e); return loadFailedQueue('bills-due', BILLS_DUE_TITLE) }) : null)) : null
  // QuickBooks connection needs a person (reconnect): owners only, only while the switch is on.
  const quickBooksQueueT = kind === 'owner' && orgProfile.features.quickbooks ? () => loadQuickBooksNeedsYouQueue(admin, profile.org_id).catch((e) => { console.error('today: quickbooks check failed', e); return null }) : null
  // QuickBooks: records the CRM could not send without a person (Retry / Skip on Settings → QuickBooks).
  const quickBooksStuckT = kind === 'owner' && orgProfile.features.quickbooks ? () => loadQuickBooksStuckQueue(admin, profile.org_id).catch((e) => { console.error('today: quickbooks stuck check failed', e); return null }) : null
  const shiftsQueueT = clockOn ? () => loadOpenShiftsQueue(admin, profile.org_id).catch((e) => { console.error('today: open shifts failed', e); return null }) : null
  // Online payments: a lost dispute on a job already collected / paid in payroll — payroll admins review commission.
  const reversalsOn = (kind === 'ops' || kind === 'owner') && isPayrollAdminRole(profile.role) && orgProfile.features.onlinePayments
  const reversalsT = reversalsOn ? () => loadPaymentReversalsQueue(admin, profile.org_id).catch((e) => { console.error('today: payment reversals failed', e); return null }) : null
  // Leads nobody has contacted: owners see them in the owner list (loadOwnerExceptions); everyone else but field roles sees their own.
  // Office staff (ops) get the company-wide list (the office's own list, as the dashboard's callbacks card was); closers only their own.
  const myLeadsWaitingT = kind === 'closer' || kind === 'ops' ? () => loadLeadsWaitingQueue(admin, profile.org_id, new Date(), kind === 'ops' ? {} : { ownerUserId: profile.id }).catch((e) => { console.error('today: leads waiting failed', e); return leadsWaitingFailedQueue() }) : null
  // Insurance (switch on): claims whose next step is late (adjuster meetings are ordinary appointments and show in the closer's own lists).
  const insuranceOn = orgProfile.features.insurance
  const claimsQueueT = insuranceOn && (kind === 'owner' || kind === 'ops') ? () => loadInsuranceClaimsQueue(admin, profile.org_id).catch((e) => { console.error('today: insurance claims failed', e); return insuranceClaimsFailedQueue() }) : null
  // Office-only extras that used to be dashboard cards: visits left from earlier days, visits with no crew, (company-wide).
  // Same category scope as the other visit lists.
  // A read that fails stays on the list as a "couldn’t load" row (never an empty list that looks like all clear).
  const officeVisitQueuesT = visitsOn && visitCardsOn ? () => Promise.all([
    loadCarriedOverVisitsQueue(admin, profile.org_id, new Date(), undefined, recordScopeOf(profile)).catch((e) => { console.error('today: carried-over visits failed', e); return loadFailedQueue('carried-over-visits', 'Visits left from earlier days') }),
    loadUnassignedVisitsQueue(admin, profile.org_id, new Date(), undefined, recordScopeOf(profile)).catch((e) => { console.error('today: unassigned visits failed', e); return loadFailedQueue('unassigned-visits', 'Visits with no crew') }),
  ]).then((qs) => qs.filter((q) => q.count > 0 || q.empty.includes('couldn’t load'))) : null
  const visitsT = visitsOn && visitCardsOn ? () => loadServiceVisitQueues(admin, profile.org_id, new Date(), recordScopeOf(profile)).catch((e) => { console.error('today: visits failed', e); return [] as Queue[] }) : null
  const closerT = kind === 'closer' ? () => loadCloserQueues(admin, profile.org_id, profile.id, new Date(), { money: true }) : null
  const opsT = kind === 'ops' ? () => loadOpsQueues(admin, profile.org_id) : null
  const ownerT = kind === 'owner' ? () => loadOwnerExceptions(admin, profile.org_id, new Date(), { money: hasFinancials(perms) }) : null
  const needsYouT = kind === 'ops' || kind === 'owner' ? () => loadNeedsYouForViewer(admin, profile.org_id, profile, canAccessJobBoardFromPermissionNames(perms)) : null
  // AI changes waiting for THIS person's Approve (the switch must be on; a failed read just hides the card).
  const aiChangesT = orgProfile.features.aiConnectorWrites ? () => loadAiChangesQueue(admin, profile.org_id, profile.id).catch((e) => { console.error('today: AI changes failed', e); return null }) : null
  // Reminders (company switch on): mine for everyone, everyone else's for owner / office (the same reader, lib/reminders.ts).
  const remindersOn = orgProfile.features.reminders
  // "Make a visit" on a reminder: service plans on AND the viewer may edit visits (lib/service-plans-access.ts).
  const canMakeVisitP: Promise<boolean> = remindersOn && orgProfile.features.servicePlans ? resolveServicePlanAccess(admin, profile.id, profile).catch(() => null).then((a) => a?.edit === true) : Promise.resolve(false)
  const myRemindersT = remindersOn ? () => canMakeVisitP.then((canMakeVisit) => loadRemindersQueue(admin, profile.org_id, profile, 'mine', new Date(), { canMakeVisit }).catch((e) => { console.error('today: my reminders failed', e); return null })) : null
  const otherRemindersT = remindersOn && canSeeAllReminders(profile) ? () => canMakeVisitP.then((canMakeVisit) => loadRemindersQueue(admin, profile.org_id, profile, 'others', new Date(), { canMakeVisit }).catch((e) => { console.error('today: reminders failed', e); return null })) : null
  const crewNotDoneT = visitCardsOn && (orgProfile.features.servicePlans || orgProfile.features.projectTools) ? () => loadCrewNotDoneQueue(admin, profile.org_id).catch((e) => { console.error('today: crew work not done failed', e); return null }) : null

  // Uploaded contracts a closer could not finish: only for a person who can (type any price AND settle who gets credit).
  const mayFinishContract = hasMoneyRecord(perms) && (isSuperAdmin(profile) || SALE_CREDIT_EDIT_ROLES.has(String(profile.role ?? '').toLowerCase()))
  const contractsT = mayFinishContract ? () => loadContractsToFinishQueue(admin, profile.org_id).catch((e) => { console.error('today: contracts to finish failed', e); return loadFailedQueue('contracts-to-finish', 'Signed contracts to finish') }) : null

  const reads = <T>(task: T, ...ids: string[]): T | null => (only && !ids.some((id) => only.has(id)) ? null : task)

  // One wait for all of them, slowest first-in-line (Needs you and the owner list are the longest chains). A read with no catch of
  // its own (the invoice-money check, the role queues, Needs you) still fails the call exactly as before.
  const [
    needsYouReport, ownerQueuesOrNull, commissionWaiting, messagesBlocked, unpaidInvoices, doorCollections, quickBooksQueue, quickBooksStuck,
    shiftsQueue, reversals, myLeadsWaiting, claimsQueue, officeVisitQueuesOrNull, visitQueuesOrNull, closerQueuesOrNull,
    opsQueuesOrNull, aiChanges, myReminders, otherReminders, crewNotDone, contractsToFinish, draws, billsDue,
  ] = await runTasksCapped([
    reads(needsYouT, 'health'), reads(ownerT, 'no-outcome', 'unsigned-proposals', 'overdue-installs', 'unscheduled-jobs', 'texts-waiting', 'leads-waiting', 'sisu-review'),
    reads(commissionWaitingT, 'commission-changes-waiting'), reads(messagesBlockedT, 'customer-messages-blocked'), reads(unpaidInvoicesT, 'unpaid-invoices'),
    reads(doorCollectionsT, 'door-collections'), reads(quickBooksQueueT, 'quickbooks-reconnect'), reads(quickBooksStuckT, 'quickbooks-stuck'),
    reads(shiftsQueueT, 'open-shifts'), reads(reversalsT, 'payment-reversals'), reads(myLeadsWaitingT, 'leads-waiting'), reads(claimsQueueT, 'insurance-claims'),
    reads(officeVisitQueuesT, 'carried-over-visits', 'unassigned-visits'), reads(visitsT, 'todays-visits', 'skipped-visits'),
    reads(closerT, 'today-appointments', 'outcomes-to-log', 'unsigned-proposals'), reads(opsT, 'jobs-to-schedule', 'orders-to-send', 'awaiting-payment'),
    reads(aiChangesT, 'ai-changes'), reads(myRemindersT, 'my-reminders'), reads(otherRemindersT, 'all-reminders'), reads(crewNotDoneT, 'crew-not-done'), reads(contractsT, 'contracts-to-finish'), reads(drawsT, 'draws-waiting'), reads(billsDueT, 'bills-due'),
  ] as const, TODAY_QUEUE_CONCURRENCY)
  const visitQueues: Queue[] = visitQueuesOrNull ?? []
  const closerQueues: Queue[] = closerQueuesOrNull ?? []
  const opsQueues: Queue[] = opsQueuesOrNull ?? []
  const ownerQueues: Queue[] = ownerQueuesOrNull ?? []
  const report = needsYouReport
  const officeVisitQueues = officeVisitQueuesOrNull ?? []
  // The one Needs-you rule (lib/data-health.ts): owner everything, ops operational rows, anyone else nothing.
  const needsYou = report?.report ?? null
  const needsYouAudience: 'owner' | 'ops' = report?.audience === 'owner' ? 'owner' : 'ops'

  const queuesAll = [...(myReminders && (myReminders.count > 0 || (myReminders.upcoming?.length ?? 0) > 0) ? [myReminders] : []), ...(otherReminders && (otherReminders.count > 0 || (otherReminders.upcoming?.length ?? 0) > 0) ? [otherReminders] : []), ...(aiChanges && aiChanges.count > 0 ? [aiChanges] : []), ...applyTodayProfile([...(quickBooksQueue ? [quickBooksQueue] : []), ...(quickBooksStuck ? [quickBooksStuck] : []), ...(messagesBlocked ? [messagesBlocked] : []), ...(reversals && reversals.count > 0 ? [reversals] : []), ...(commissionWaiting ? [commissionWaiting] : []), ...(shiftsQueue ? [shiftsQueue] : []), ...(contractsToFinish && (contractsToFinish.count > 0 || contractsToFinish.empty.includes('couldn’t load')) ? [contractsToFinish] : []), ...(visitCardsOn ? visibleVisitQueues(visitQueues) : []), ...officeVisitQueues, ...(crewNotDone && crewNotDone.count > 0 ? [crewNotDone] : []), ...(doorCollections && doorCollections.count > 0 ? [doorCollections] : []), ...(draws && (draws.count > 0 || draws.empty.includes('couldn’t load')) ? [draws] : []), ...(billsDue && (billsDue.count > 0 || billsDue.empty.includes('couldn’t load')) ? [billsDue] : []), ...(unpaidInvoices && (unpaidInvoices.count > 0 || unpaidInvoices.empty.includes('couldn’t load')) ? [unpaidInvoices] : []), ...(myLeadsWaiting && (myLeadsWaiting.count > 0 || myLeadsWaiting.empty.includes('couldn’t load')) ? [myLeadsWaiting] : []), ...(claimsQueue && (claimsQueue.count > 0 || claimsQueue.empty.includes('couldn’t load')) ? [claimsQueue] : []), ...closerQueues, ...opsQueues, ...ownerQueues], orgProfile.today, orgProfile.terms)]
  // A person limited to some work categories sees only rows inside them (owners and admins are never limited).
  // Unanswered texts only for a person who can open the page that answers them (app/admin/texting: the owner).
  const openable = isSuperAdmin(profile) ? queuesAll : queuesAll.filter((q) => q.id !== 'texts-waiting')
  const queues = await scopeQueues(admin, profile.org_id, categoryScopeOf(profile), openable)
  return { queues, needsYou, needsYouAudience, visitsOn, visitQueues, unpaidInvoices }
}

// ---------------------------------------------------------------------------------------------------------------------
// Record scope: the Customer File's "Needs doing" strip. It CALLS the same readers Today's cards use (listUnsignedProposals,
// loadUnpaidInvoices + invoiceDaysOverdue, listReminders) and filters by this record. A reader that cannot filter by record
// is not here (no second query is written for it). Design: design-main-pages.md 0.1.
// ---------------------------------------------------------------------------------------------------------------------

export { NEEDS_SEVERITY_ORDER, queuesToNeeds, sortNeeds, type NeedsItem, type NeedsSeverity, type TodayNeeds } from '@/lib/needs-doing-pure'
import { sortNeeds, type NeedsItem } from '@/lib/needs-doing-pure'

export type RecordNeedsScope = { customerId: string; dealId?: string | null; jobId?: string | null }
export type RecordNeedsViewer = {
  id: string
  /** Setters, canvassers, inside sales, field techs: no sales and no money items, whatever else they may open. */
  fieldRole: boolean
  /** Money items only for people who see money (reports:financials or money:record). */
  money: boolean
  /** Reminders switch is on for the company. */
  reminders: boolean
  /** Left out = "Quote ... waiting for a signature". */
  quote?: { word: string; byApproval: boolean }
}

/**
 * What needs doing on ONE customer / deal / job, for this viewer. A reader that fails is reported in `failed` (the strip says
 * "couldn't load"), never as "all caught up". Field roles get nothing of sales or money.
 */
export async function loadRecordNeeds(
  admin: SupabaseClient,
  orgId: string,
  viewer: RecordNeedsViewer,
  scope: RecordNeedsScope,
  now = new Date()
): Promise<{ items: NeedsItem[]; failed: string[] }> {
  const items: NeedsItem[] = []
  const failed: string[] = []
  const zone = await loadOrgTimeZone(admin, orgId)
  const today = ymdInZone(now, zone)

  if (!viewer.fieldRole && scope.dealId) {
    // The company's own word for it ("Bid"), and what the customer has to do (sign it, or approve it online).
    const word = viewer.quote?.word ?? 'Quote'
    try {
      const open = await listUnsignedProposals(admin, orgId, { opportunityId: scope.dealId })
      const lastSends = await lastLinkSends(admin, orgId, open.map((p) => p.id))
      for (const p of open) {
        const sent = quoteSent(p.recorded_sent_at, lastSends.get(p.id), zone)
        // Days on the company's calendar; with no recorded send it is only how long the quote has waited.
        const days = Math.max(0, daysBetweenYmd(sent.day ?? ymdInZone(new Date(p.sent_at), zone), today))
        const ago = `${days} day${days === 1 ? '' : 's'}`
        items.push({
          key: `proposal:${p.id}`,
          kind: 'proposal',
          title: `${word} ${p.proposal_number ?? ''} ${viewer.quote?.byApproval ? 'awaiting approval' : 'waiting for a signature'}`.replace('  ', ' '),
          detail: !sent.day ? (days === 0 ? 'Waiting since today' : `Waiting ${ago}`) : days === 0 && !sent.resent ? 'Sent today' : `${sent.resent ? 'First sent' : 'Sent'} ${formatDateShort(sent.day)}, ${ago} ago`,
          ref: p.proposal_number ? `${word} ${p.proposal_number}` : word,
          severity: days >= 3 ? 'late' : 'soon',
          action: { label: `Open ${word.toLowerCase()}`, href: `/proposals/${p.id}` },
          source: 'unsigned-proposals',
        })
      }
    } catch (e) {
      console.error('needs-doing: unsigned proposals failed', e)
      failed.push(`${word}s`)
    }
  }

  if (!viewer.fieldRole && viewer.money) {
    try {
      // This customer's invoices only (their own, and their jobs' — a job invoice names its customer through the job).
      const { data: jobs, error: jobsError } = await orgDb(admin, orgId).from('production_jobs').select('id').eq('customer_id', scope.customerId).limit(200)
      if (jobsError) throw new Error(`needs-doing: read jobs: ${jobsError.message}`)
      const jobIds = Array.from(new Set([...((jobs ?? []) as Array<{ id: string }>).map((j) => j.id), ...(scope.jobId ? [scope.jobId] : [])]))
      const loaded = await loadUnpaidInvoices(admin, orgId, { customerId: scope.customerId, jobIds })
      // A read that hit its cap may be missing rows: never say "all caught up" on it.
      if (loaded?.capped) throw new Error('needs-doing: unpaid invoices read was capped')
      for (const r of loaded?.rows ?? []) {
        const late = invoiceDaysOverdue(r.dueAt, today, r.balanceCents)
        items.push({
          key: `invoice:${r.id}`,
          kind: 'invoice',
          title: `Invoice ${r.invoiceNumber} unpaid${r.billedTo ? ` by ${r.billedTo}` : ''}`,
          detail: `${formatCents(r.balanceCents)} owed · ${late > 0 ? `${late} day${late === 1 ? '' : 's'} overdue` : r.dueAt ? `due ${formatDateShort(r.dueAt.slice(0, 10))}` : 'no due date'}`,
          ref: r.jobNumber ? `Job ${r.jobNumber} · Invoice ${r.invoiceNumber}` : `Invoice ${r.invoiceNumber}`,
          severity: late > 0 ? 'late' : 'soon',
          action: { label: 'Open invoice', href: `/invoices/${r.id}/print` },
          source: 'unpaid-invoices',
        })
      }
    } catch (e) {
      console.error('needs-doing: unpaid invoices failed', e)
      failed.push('Invoices')
    }
  }

  if (viewer.reminders) {
    try {
      const rows = await listReminders(admin, orgId, { viewerId: viewer.id, limit: 50, target: { customerId: scope.customerId } })
      for (const r of rows.filter((x) => x.assigneeId === viewer.id || x.createdById === viewer.id)) {
        items.push({
          key: `reminder:${r.id}`,
          kind: 'reminder',
          title: r.body,
          detail: `${r.dueOn < today ? 'Overdue · ' : r.dueOn === today ? 'Today · ' : ''}${formatDateWeekday(r.dueOn)}${r.dueTime ? ` · ${taskTimeLabel(r.dueTime, r.durationMinutes)}` : ''}`,
          ref: 'Reminder',
          severity: r.dueOn < today ? 'late' : r.dueOn === today ? 'today' : 'soon',
          action: { label: 'Done', reminderId: r.id },
          source: 'reminders',
        })
      }
    } catch (e) {
      console.error('needs-doing: reminders failed', e)
      failed.push('Reminders')
    }
  }

  return { items: sortNeeds(items), failed }
}
