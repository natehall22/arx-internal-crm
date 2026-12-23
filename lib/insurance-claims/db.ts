/**
 * Insurance claims: server reads and writes (service client, every query company-scoped through orgDb).
 * Rules live in lib/insurance-claims/rules.ts. Every read tolerates the migration not being applied (202612010130):
 * no table = "not set up yet", never an error page, and a company's existing insurance fields keep working.
 *
 * Money: invoices are made through createCustomAmountInvoice (lib/invoices.ts) as billing of the contract. Nothing here touches
 * the sale amount, the commission base or paid-in-full.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { formatInTimeZone } from 'date-fns-tz'
import { orgDb } from '@/lib/supabase/org-db'
import { isMissingTable } from '@/lib/supabase/errors'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { ymdInZone } from '@/lib/payroll-week-schedule'
import { loadInvoiceOwed, type OwedInvoiceRow } from '@/lib/invoice-balance'
import { createCustomAmountInvoice } from '@/lib/invoices'
import { isTimeAndMaterialsJob } from '@/lib/job-commission-base'
import { evaluateJobCollection } from '@/lib/job-collection'
import { collectionInvoiceFields, loadJobInvoiceFacts } from '@/lib/job-invoice-tax'
import { ADJUSTER_MEETING_APPOINTMENT_TYPE } from '@/lib/adjuster-meeting'
import { resolveJobOpportunityId, resolveJobProposalId } from '@/lib/job-sold-scope'
import type { InsuranceStage } from '@/lib/types/database'
import {
  CLAIM_INVOICE_KINDS,
  CLAIM_STAGE_LABELS,
  CLOSED_STAGES,
  INSURANCE_CLAIMS_SETTINGS_KEY,
  claimInvoiceLine,
  claimMoney,
  claimNeedsAttention,
  claimQueueReasons,
  effectiveNextStep,
  isClaimStage,
  isMortgageCheckStatus,
  packageFollowUpDue,
  readClaimSettings,
  type ClaimInvoiceFacts,
  type ClaimInvoiceKind,
  type ClaimMoney,
  type InsuranceClaimSettings,
  type NextStep,
} from '@/lib/insurance-claims/rules'

const CLAIM_COLS =
  'id, job_id, next_step, next_due_on, next_step_set_on, next_step_set_by, deductible_cents, supplement_requested_cents, adjuster_email, mortgage_company, mortgage_check_status, mortgage_check_updated_at, package_sending_at, package_sent_at, package_sent_by, package_sent_to, package_followup_at, updated_at'

export type ClaimRow = {
  id: string
  job_id: string
  next_step: string | null
  next_due_on: string | null
  next_step_set_on: string | null
  next_step_set_by: string | null
  deductible_cents: number | null
  supplement_requested_cents: number | null
  adjuster_email: string | null
  mortgage_company: string | null
  mortgage_check_status: string | null
  mortgage_check_updated_at: string | null
  package_sending_at: string | null
  package_sent_at: string | null
  package_sent_by: string | null
  package_sent_to: string | null
  package_followup_at: string | null
  updated_at: string
}

export type ClaimJob = {
  id: string
  job_number: string | null
  status: string | null
  job_source: string | null
  insurance_stage: InsuranceStage | null
  acv_amount: number | null
  depreciation_amount: number | null
  supplement_amount: number | null
  claim_number: string | null
  insurance_company: string | null
  address_text: string | null
  customer_id: string | null
  project_id: string | null
  linked_proposal_id: string | null
  accepted_proposal_id: string | null
  sale_amount: number | null
  allow_close_with_balance: boolean | null
  close_balance_by: string | null
}

const JOB_COLS = 'id, job_number, status, job_source, insurance_stage, acv_amount, depreciation_amount, supplement_amount, claim_number, insurance_company, address_text, customer_id, project_id, linked_proposal_id, accepted_proposal_id, sale_amount, allow_close_with_balance, close_balance_by'

const LIVE_JOB_STATUS_NOT = 'cancelled'

export async function loadClaimSettings(admin: SupabaseClient, orgId: string): Promise<InsuranceClaimSettings> {
  const { data } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
  const s = (data?.settings ?? {}) as Record<string, unknown>
  return readClaimSettings(s[INSURANCE_CLAIMS_SETTINGS_KEY])
}

export async function loadClaimJob(admin: SupabaseClient, orgId: string, jobId: string): Promise<ClaimJob | null> {
  const { data } = await orgDb(admin, orgId).from('production_jobs').select(JOB_COLS).eq('id', jobId).maybeSingle()
  return (data as ClaimJob | null) ?? null
}

/** The claim row, or null (no row yet, or the migration is not applied: `ready` says which). */
export async function loadClaimRow(admin: SupabaseClient, orgId: string, jobId: string): Promise<{ row: ClaimRow | null; ready: boolean }> {
  const { data, error } = await orgDb(admin, orgId).from('job_insurance_claims').select(CLAIM_COLS).eq('job_id', jobId).maybeSingle()
  if (error) {
    if (isMissingTable(error)) return { row: null, ready: false }
    throw new Error(`claim read failed: ${error.message}`) // roofing-ok: insurance-gated
  }
  return { row: (data as ClaimRow | null) ?? null, ready: true }
}

/** Company-zone day each job entered its CURRENT stage (from the stage log). A job with no log row / a stale one is missing from the map. */
export async function loadStageEnteredOn(admin: SupabaseClient, orgId: string, jobs: { id: string; stage: InsuranceStage | null }[], tz: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const ids = jobs.map((j) => j.id)
  const stageOf = new Map(jobs.map((j) => [j.id, j.stage]))
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await orgDb(admin, orgId)
      .from('job_insurance_stage_log')
      .select('job_id, to_stage, entered_at')
      .in('job_id', ids.slice(i, i + 150))
      .order('entered_at', { ascending: false })
      .limit(5000)
    if (error) {
      if (isMissingTable(error)) return out
      throw new Error(`stage log read failed: ${error.message}`)
    }
    for (const r of (data ?? []) as { job_id: string; to_stage: string | null; entered_at: string }[]) {
      if (out.has(r.job_id)) continue
      // Newest row per job; it only counts while it names the job's current stage.
      if (r.to_stage === stageOf.get(r.job_id)) out.set(r.job_id, ymdInZone(new Date(r.entered_at), tz))
      else out.set(r.job_id, '')
    }
  }
  for (const [k, v] of Array.from(out)) if (!v) out.delete(k)
  return out
}

export type ClaimStepInvoice = ClaimInvoiceFacts & { kind: ClaimInvoiceKind; number: string }

/** The invoices made from the claim card, with what is still owed on each. */
export async function loadClaimInvoices(admin: SupabaseClient, orgId: string, jobId: string): Promise<ClaimStepInvoice[]> {
  const { data, error } = await orgDb(admin, orgId).from('job_claim_invoices').select('kind, invoice_id').eq('job_id', jobId)
  if (error) {
    if (isMissingTable(error)) return []
    throw new Error(`claim invoices read failed: ${error.message}`) // roofing-ok: insurance-gated
  }
  const links = ((data ?? []) as { kind: string; invoice_id: string | null }[]).filter((l) => l.invoice_id)
  if (links.length === 0) return []
  // org-scope-ok: invoice ids come from job_claim_invoices rows loaded company-scoped just above; also pinned to the job
  const { data: inv } = await admin.from('job_invoices').select('*').in('id', links.map((l) => l.invoice_id as string)).eq('job_id', jobId)
  const rows = (inv ?? []) as Array<OwedInvoiceRow & { invoice_number: string }>
  const byId = new Map(rows.map((i) => [i.id, i]))
  // THE balance rule (lib/invoice-balance.ts): money on the job counts even when it was never applied to the invoice.
  let owed = new Map<string, { paidCents: number }>()
  try {
    owed = await loadInvoiceOwed(admin, orgId, rows)
  } catch {
    owed = new Map()
  }
  const out: ClaimStepInvoice[] = []
  for (const l of links) {
    const i = byId.get(l.invoice_id as string)
    if (!i || !(CLAIM_INVOICE_KINDS as readonly string[]).includes(l.kind)) continue
    const paid = i.status === 'void' ? 0 : owed.get(i.id)?.paidCents ?? 0
    out.push({ kind: l.kind as ClaimInvoiceKind, id: i.id, number: i.invoice_number, status: i.status, totalCents: i.total_cents, paidCents: paid })
  }
  return out
}

export type ClaimView = {
  ready: boolean
  version: string | null
  jobId: string
  stage: InsuranceStage | null
  stageLabel: string | null
  stageEnteredOn: string | null
  next: NextStep | null
  manualStep: { step: string | null; dueOn: string | null } | null
  settings: { nextSteps: boolean; packageReminderDays: number; packageEnabled: boolean }
  claimNumber: string | null
  insuranceCompany: string | null
  adjusterEmail: string | null
  mortgage: { company: string | null; status: string | null } | null
  /** The job's adjuster meetings, read from the existing appointments (booked by inside sales); nothing is stored on the claim. */
  meetings: ClaimMeeting[]
  package: { sentAt: string | null; sentTo: string | null; followUpDue: boolean; daysSince: number; sending: boolean }
  timeZone: string
  /** Money parts: null when the viewer may not see job billing. */
  money: (ClaimMoney & { deductibleCents: number | null; supplementRequestedCents: number | null; invoices: ClaimStepInvoice[] }) | null
}

export type ClaimMeeting = { id: string; at: string; localDate: string; localTime: string; status: string; attendee: string | null }

/** The job's paid-in-full / still-to-collect answer from THE one rule (lib/job-collection.ts); null when the job has no sale amount to compare against. */
export async function loadJobCollectionFacts(admin: SupabaseClient, job: Pick<ClaimJob, 'id' | 'sale_amount' | 'allow_close_with_balance' | 'close_balance_by'>): Promise<{ paidInFull: boolean; remainingCents: number } | null> {
  // org-scope-ok: the job id was loaded company-scoped by the caller (job_payments has no org_id)
  const { data: pay } = await admin.from('job_payments').select('amount_cents, funding_status').eq('job_id', job.id)
  const facts = await loadJobInvoiceFacts(admin, [job.id])
  const c = evaluateJobCollection({
    ...collectionInvoiceFields(facts.get(job.id)),
    saleAmount: job.sale_amount,
    payments: ((pay ?? []) as { amount_cents: number | null; funding_status: string | null }[]).map((p) => ({ amount_cents: p.amount_cents, funding_status: p.funding_status })),
    allowCloseWithBalance: job.allow_close_with_balance,
    closeBalanceBy: job.close_balance_by,
  })
  if (c.missingSaleAmount) return null
  return { paidInFull: c.paidInFull, remainingCents: Math.max(0, c.remainingCents) }
}

/** The job's adjuster meetings: the appointments inside sales already books (type adjuster_meeting) on the job's deal. Read only. */
export async function loadJobMeetings(admin: SupabaseClient, orgId: string, job: ClaimJob, tz: string): Promise<ClaimMeeting[]> {
  const proposalId = await resolveJobProposalId(admin, orgId, job)
  const oppId = await resolveJobOpportunityId(admin, orgId, proposalId, job.project_id, job.address_text)
  if (!oppId) return []
  const { data } = await orgDb(admin, orgId)
    .from('scheduled_appointments')
    .select('id, scheduled_for, status, closer_user_id')
    .eq('opportunity_id', oppId)
    .eq('appointment_type', ADJUSTER_MEETING_APPOINTMENT_TYPE)
    .neq('status', 'cancelled')
    .order('scheduled_for', { ascending: false })
    .limit(5)
  const rows = (data ?? []) as { id: string; scheduled_for: string; status: string; closer_user_id: string | null }[]
  const names = new Map<string, string>()
  const ids = Array.from(new Set(rows.map((r) => r.closer_user_id).filter((x): x is string => !!x)))
  if (ids.length) {
    const { data: u } = await orgDb(admin, orgId).from('users').select('id, full_name').in('id', ids)
    for (const x of (u ?? []) as { id: string; full_name: string | null }[]) if (x.full_name) names.set(x.id, x.full_name)
  }
  return rows.map((r) => ({ id: r.id, at: r.scheduled_for, localDate: formatInTimeZone(new Date(r.scheduled_for), tz, 'yyyy-MM-dd'), localTime: formatInTimeZone(new Date(r.scheduled_for), tz, 'h:mm a'), status: r.status, attendee: r.closer_user_id ? names.get(r.closer_user_id) ?? null : null }))
}

export async function loadClaimView(admin: SupabaseClient, orgId: string, jobId: string, opts: { canBill: boolean; now?: Date }): Promise<ClaimView | null> {
  const job = await loadClaimJob(admin, orgId, jobId)
  if (!job) return null
  const [tz, settings, claim] = await Promise.all([loadOrgTimeZone(admin, orgId), loadClaimSettings(admin, orgId), loadClaimRow(admin, orgId, jobId)])
  const today = ymdInZone(opts.now ?? new Date(), tz)
  const enteredMap = await loadStageEnteredOn(admin, orgId, [{ id: job.id, stage: job.insurance_stage }], tz).catch(() => new Map<string, string>())
  const enteredOn = enteredMap.get(job.id) ?? null
  const row = claim.row
  // With next steps off only a step a person typed shows (no stage defaults, so a job's stage never nags on its own).
  const stepSettings: InsuranceClaimSettings = settings.nextSteps ? settings : { ...settings, steps: Object.fromEntries(Object.keys(settings.steps).map((k) => [k, { step: '', days: 0 }])) as InsuranceClaimSettings['steps'] }
  const next = effectiveNextStep({ stage: job.insurance_stage, enteredOn, manual: row ? { step: row.next_step, dueOn: row.next_due_on, setOn: row.next_step_set_on } : null, settings: stepSettings, today })
  const meetings = await loadJobMeetings(admin, orgId, job, tz).catch(() => [] as ClaimMeeting[])
  const sentOn = row?.package_sent_at ? ymdInZone(new Date(row.package_sent_at), tz) : null
  const followOn = row?.package_followup_at ? ymdInZone(new Date(row.package_followup_at), tz) : null
  const pkg = packageFollowUpDue({ stage: job.insurance_stage, sentOn, followUpOn: followOn, today, everyDays: settings.packageEnabled ? settings.packageReminderDays : 0 })
  let money: ClaimView['money'] = null
  if (opts.canBill) {
    const invoices = await loadClaimInvoices(admin, orgId, jobId).catch(() => [] as ClaimStepInvoice[])
    const byKind: Partial<Record<ClaimInvoiceKind, ClaimInvoiceFacts>> = {}
    for (const i of invoices) byKind[i.kind] = i
    const coll = await loadJobCollectionFacts(admin, job).catch(() => null)
    const m = claimMoney({ stage: job.insurance_stage, acvAmount: job.acv_amount, supplementAmount: job.supplement_amount, depreciationAmount: job.depreciation_amount, deductibleCents: row?.deductible_cents ?? null, invoices: byKind, paidInFull: coll?.paidInFull, remainingCents: coll?.remainingCents ?? null })
    money = { ...m, deductibleCents: row?.deductible_cents ?? null, supplementRequestedCents: row?.supplement_requested_cents ?? null, invoices }
  }
  return {
    ready: claim.ready,
    version: row?.updated_at ?? null,
    jobId,
    stage: job.insurance_stage,
    stageLabel: job.insurance_stage ? CLAIM_STAGE_LABELS[job.insurance_stage] : null,
    stageEnteredOn: enteredOn,
    next,
    manualStep: row ? { step: row.next_step, dueOn: row.next_due_on } : null,
    settings: { nextSteps: settings.nextSteps, packageReminderDays: settings.packageReminderDays, packageEnabled: settings.packageEnabled },
    claimNumber: job.claim_number,
    insuranceCompany: job.insurance_company,
    adjusterEmail: row?.adjuster_email ?? null,
    mortgage: row && (row.mortgage_company || row.mortgage_check_status) ? { company: row.mortgage_company, status: row.mortgage_check_status } : null,
    meetings,
    package: { sentAt: row?.package_sent_at ?? null, sentTo: row?.package_sent_to ?? null, followUpDue: pkg.due, daysSince: pkg.daysSince, sending: !!row?.package_sending_at && !row.package_sent_at },
    timeZone: tz,
    money,
  }
}

// ── Saving the claim's own fields ───────────────────────────────────────────────────────────────────────────────────

export type ClaimPatch = {
  nextStep?: string | null
  nextDueOn?: string | null
  deductibleCents?: number | null
  supplementRequestedCents?: number | null
  adjusterEmail?: string | null
  mortgageCompany?: string | null
  mortgageCheckStatus?: string | null
  followedUp?: boolean
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/

/** Pure: a request body → the fields to save, or a plain-words refusal. Unknown keys are refused. */
export function parseClaimPatch(body: unknown): { patch: ClaimPatch; version: string | null } | { error: string } {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
  const patch: ClaimPatch = {}
  let version: string | null = null
  for (const [k, v] of Object.entries(b)) {
    switch (k) {
      case 'version':
        version = typeof v === 'string' && v ? v : null
        break
      case 'nextStep': {
        if (v === null || v === '') patch.nextStep = null
        else if (typeof v === 'string' && v.trim().length <= 200) patch.nextStep = v.replace(/[\r\n\t]+/g, ' ').trim()
        else return { error: 'The next step must be 200 characters or fewer' }
        break
      }
      case 'nextDueOn':
        if (v === null || v === '') patch.nextDueOn = null
        else if (typeof v === 'string' && YMD_RE.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`))) patch.nextDueOn = v
        else return { error: 'Use a real date for the due day' }
        break
      case 'deductibleCents':
      case 'supplementRequestedCents':
        if (v === null) patch[k] = null
        else if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 100_000_000_00) patch[k] = v
        else return { error: 'Use a dollar amount of zero or more' }
        break
      case 'adjusterEmail':
        if (v === null || v === '') patch.adjusterEmail = null
        else if (typeof v === 'string' && v.trim().length <= 254 && EMAIL_RE.test(v.trim())) patch.adjusterEmail = v.trim().toLowerCase()
        else return { error: 'That adjuster email does not look right' } // roofing-ok: insurance-gated
        break
      case 'mortgageCompany':
        if (v === null || v === '') patch.mortgageCompany = null
        else if (typeof v === 'string' && v.trim().length <= 120) patch.mortgageCompany = v.trim()
        else return { error: 'Mortgage company: 120 characters or fewer' }
        break
      case 'mortgageCheckStatus':
        if (v === null || v === '') patch.mortgageCheckStatus = null
        else if (isMortgageCheckStatus(v)) patch.mortgageCheckStatus = v
        else return { error: 'Unknown check status' }
        break
      case 'followedUp':
        if (v !== true) return { error: 'followedUp must be true' }
        patch.followedUp = true
        break
      default:
        return { error: `Unknown field: ${k}` }
    }
  }
  if (Object.keys(patch).length === 0) return { error: 'Nothing to save' }
  return { patch, version }
}

/** Money fields in a patch (they need job billing access). */
export const CLAIM_MONEY_PATCH_KEYS: (keyof ClaimPatch)[] = ['deductibleCents', 'supplementRequestedCents']

/**
 * Save claim fields. One conditional write: `version` (the card's updated_at) must still match, so a second tab or a double tap gets
 * 409 "changed since you opened it" instead of overwriting. No row yet = insert (the unique job id makes a race one winner).
 */
export async function saveClaimPatch(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  jobId: string,
  patch: ClaimPatch,
  version: string | null,
  tz: string,
  now: Date = new Date()
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const stamp = now.toISOString()
  const set: Record<string, unknown> = { updated_at: stamp }
  if ('nextStep' in patch || 'nextDueOn' in patch) {
    if ('nextStep' in patch) set.next_step = patch.nextStep
    if ('nextDueOn' in patch) set.next_due_on = patch.nextDueOn
    set.next_step_set_on = ymdInZone(now, tz)
    set.next_step_set_by = userId
  }
  if ('deductibleCents' in patch) set.deductible_cents = patch.deductibleCents
  if ('supplementRequestedCents' in patch) set.supplement_requested_cents = patch.supplementRequestedCents
  if ('adjusterEmail' in patch) set.adjuster_email = patch.adjusterEmail
  if ('mortgageCompany' in patch) set.mortgage_company = patch.mortgageCompany
  if ('mortgageCheckStatus' in patch) {
    set.mortgage_check_status = patch.mortgageCheckStatus
    set.mortgage_check_updated_at = stamp
  }
  if (patch.followedUp) set.package_followup_at = stamp

  if (!(await loadClaimJob(admin, orgId, jobId))) return { ok: false, status: 404, error: 'Job not found' }
  const db = orgDb(admin, orgId)
  const { row, ready } = await loadClaimRow(admin, orgId, jobId)
  if (!ready) return { ok: false, status: 409, error: 'Claim tracking is not set up yet' } // roofing-ok: insurance-gated
  if (!row) {
    const { error } = await db.from('job_insurance_claims').insert({ job_id: jobId, ...set })
    if (error) {
      if (error.code === '23505') return { ok: false, status: 409, error: 'This claim was just changed. Reload and try again.' } // roofing-ok: insurance-gated
      throw new Error(`claim insert failed: ${error.message}`) // roofing-ok: insurance-gated
    }
    return { ok: true }
  }
  if (version && version !== row.updated_at) return { ok: false, status: 409, error: 'This claim was changed by someone else. Reload and try again.' } // roofing-ok: insurance-gated
  const { data, error } = await db.from('job_insurance_claims').update(set).eq('id', row.id).eq('updated_at', row.updated_at).select('id')
  if (error) throw new Error(`claim update failed: ${error.message}`) // roofing-ok: insurance-gated
  if (!data || data.length === 0) return { ok: false, status: 409, error: 'This claim was changed by someone else. Reload and try again.' } // roofing-ok: insurance-gated
  return { ok: true }
}

// ── Money follows the stages: one tap makes the stage invoice (billing of the contract) ─────────────────────────────

export type StageInvoiceResult =
  | { ok: true; invoiceId: string; number: string; amountCents: number }
  | { ok: false; status: number; error: string; needsConfirm?: boolean }

export async function createStageInvoice(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  jobId: string,
  kind: ClaimInvoiceKind,
  amountOverrideCents: number | null,
  opts: { confirmOver?: boolean } = {}
): Promise<StageInvoiceResult> {
  const job = await loadClaimJob(admin, orgId, jobId)
  if (!job) return { ok: false, status: 404, error: 'Job not found' }
  if (job.job_source !== 'insurance') return { ok: false, status: 409, error: 'This job is not an insurance job' } // roofing-ok: insurance-gated
  if (job.status === LIVE_JOB_STATUS_NOT) return { ok: false, status: 409, error: 'This job was cancelled' }
  if (await isTimeAndMaterialsJob(admin, orgId, jobId)) return { ok: false, status: 409, error: 'This job is billed by the hour; bill from Hours to bill' }
  const { row, ready } = await loadClaimRow(admin, orgId, jobId)
  if (!ready) return { ok: false, status: 409, error: 'Claim tracking is not set up yet' } // roofing-ok: insurance-gated

  const expectedDollars = kind === 'acv' ? job.acv_amount : kind === 'supplement' ? job.supplement_amount : kind === 'final' ? job.depreciation_amount : null
  const expectedCents = kind === 'deductible' ? row?.deductible_cents ?? null : expectedDollars == null ? null : Math.round(Number(expectedDollars) * 100)
  const amountCents = amountOverrideCents ?? expectedCents
  if (!amountCents || !Number.isFinite(amountCents) || amountCents <= 0) return { ok: false, status: 400, error: 'Enter the amount first' }

  // Running total, not just this invoice: everything already billed on the job (any kind, not void) plus this one may not pass the contract
  // plus approved supplements without the person saying so. (createCustomAmountInvoice only caps one invoice at the contract.)
  if (!opts.confirmOver) {
    const { data: billed } = await admin.from('job_invoices').select('total_cents').eq('job_id', jobId).neq('status', 'void') // org-scope-ok: job id loaded company-scoped above
    const already = ((billed ?? []) as { total_cents: number | null }[]).reduce((n, r) => n + Number(r.total_cents ?? 0), 0)
    const limit = Math.round(Number(job.sale_amount ?? 0) * 100) + Math.round(Number(job.supplement_amount ?? 0) * 100)
    if (limit > 0 && already + amountCents > limit) {
      return { ok: false, status: 409, needsConfirm: true, error: `This would bring the invoices on this job to ${fmtCents(already + amountCents)}, more than the contract plus approved supplements (${fmtCents(limit)}).` }
    }
  }

  const db = orgDb(admin, orgId)
  // The insert IS the claim (unique per job + step). A step whose invoice was voided can be made again; one in flight cannot.
  const ins = await db.from('job_claim_invoices').insert({ job_id: jobId, kind, created_by: userId }).select('id').maybeSingle()
  let linkId: string | null = (ins.data as { id: string } | null)?.id ?? null
  if (ins.error) {
    if (ins.error.code !== '23505') throw new Error(`claim invoice claim failed: ${ins.error.message}`) // roofing-ok: insurance-gated
    const { data: existing } = await db.from('job_claim_invoices').select('id, invoice_id, created_at').eq('job_id', jobId).eq('kind', kind).maybeSingle()
    const ex = existing as { id: string; invoice_id: string | null; created_at: string } | null
    if (!ex) return { ok: false, status: 409, error: 'Try again in a moment' }
    if (ex.invoice_id) {
      const { data: inv } = await admin.from('job_invoices').select('status').eq('id', ex.invoice_id).eq('job_id', jobId).maybeSingle()
      if (inv && (inv as { status: string }).status !== 'void') return { ok: false, status: 409, error: `${kindLabel(kind)} invoice was already made` }
    } else if (Date.now() - new Date(ex.created_at).getTime() < 2 * 60_000) {
      return { ok: false, status: 409, error: 'This invoice is being made. Wait a moment.' }
    }
    // Take it over (void or stale): one conditional update wins.
    let q = db.from('job_claim_invoices').update({ invoice_id: null, created_by: userId, created_at: new Date().toISOString() }).eq('id', ex.id)
    q = ex.invoice_id ? q.eq('invoice_id', ex.invoice_id) : q.is('invoice_id', null).eq('created_at', ex.created_at)
    const { data: won } = await q.select('id')
    if (!won || won.length === 0) return { ok: false, status: 409, error: 'Someone else just made this invoice' }
    linkId = ex.id
  }
  try {
    // The claim card keeps its OWN running-total guard above (contract + approved supplements, confirmOver): a supplement
    // legitimately bills past the signed amount, so the Create-invoice cover check does not apply here.
    const invoice = await createCustomAmountInvoice(admin, jobId, userId, amountCents, claimInvoiceLine(kind, job.claim_number), { noContractCap: true })
    const link = await db.from('job_claim_invoices').update({ invoice_id: invoice.id }).eq('id', linkId as string).is('invoice_id', null).select('id')
    if (link.error || !link.data || link.data.length === 0) {
      // The invoice exists but the step could not be tied to it: take the unused draft back so a retry cannot bill the step twice.
      // org-scope-ok: invoice.id was just made for this company's job above
      await admin.from('job_invoice_items').delete().eq('invoice_id', invoice.id)
      await admin.from('job_invoices').delete().eq('id', invoice.id).eq('status', 'draft') // org-scope-ok: just made above
      throw new Error('Could not record the invoice against the claim. Nothing was billed; try again.') // roofing-ok: insurance-gated
    }
    return { ok: true, invoiceId: invoice.id, number: invoice.invoice_number, amountCents }
  } catch (e) {
    await db.from('job_claim_invoices').delete().eq('id', linkId as string).is('invoice_id', null)
    return { ok: false, status: 400, error: e instanceof Error ? e.message : 'Could not make the invoice' }
  }
}

const fmtCents = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

function kindLabel(kind: ClaimInvoiceKind): string {
  return kind === 'acv' ? 'ACV' : kind === 'deductible' ? 'Deductible' : kind === 'supplement' ? 'Supplement' : 'Final'
}

// ── Queues (Today "Needs you" + morning email) ──────────────────────────────────────────────────────────────────────

export type ClaimQueueRow = { jobId: string; jobNumber: string; address: string | null; stage: InsuranceStage; reasons: { kind: 'next_step' | 'package'; text: string }[]; manualStep: string | null; overdueDays: number }

/** Open insurance claims that need a person today. Company-wide; the caller adds scope. Empty when the switch for next steps is off. */
export async function loadClaimQueueRows(admin: SupabaseClient, orgId: string, now = new Date(), cap = 25): Promise<{ rows: ClaimQueueRow[]; count: number }> {
  const [tz, settings] = await Promise.all([loadOrgTimeZone(admin, orgId), loadClaimSettings(admin, orgId)])
  if (!settings.nextSteps && !settings.packageEnabled) return { rows: [], count: 0 }
  const today = ymdInZone(now, tz)
  const { data, error } = await orgDb(admin, orgId)
    .from('production_jobs')
    .select('id, job_number, address_text, insurance_stage, status')
    .eq('job_source', 'insurance')
    .not('insurance_stage', 'is', null)
    .not('insurance_stage', 'in', `(${CLOSED_STAGES.join(',')})`)
    .neq('status', LIVE_JOB_STATUS_NOT)
    .limit(1000)
  if (error) throw new Error(`claims queue read failed: ${error.message}`) // roofing-ok: insurance-gated
  const jobs = ((data ?? []) as { id: string; job_number: string | null; address_text: string | null; insurance_stage: string; status: string | null }[]).filter((j) => isClaimStage(j.insurance_stage))
  if (jobs.length === 0) return { rows: [], count: 0 }
  const entered = await loadStageEnteredOn(admin, orgId, jobs.map((j) => ({ id: j.id, stage: j.insurance_stage as InsuranceStage })), tz)
  const claims = new Map<string, ClaimRow>()
  for (let i = 0; i < jobs.length; i += 150) {
    const { data: cs, error: ce } = await orgDb(admin, orgId).from('job_insurance_claims').select(CLAIM_COLS).in('job_id', jobs.slice(i, i + 150).map((j) => j.id))
    if (ce) {
      if (isMissingTable(ce)) break
      throw new Error(`claims read failed: ${ce.message}`) // roofing-ok: insurance-gated
    }
    for (const c of (cs ?? []) as ClaimRow[]) claims.set(c.job_id, c)
  }
  const out: ClaimQueueRow[] = []
  for (const j of jobs) {
    const stage = j.insurance_stage as InsuranceStage
    if (!claimNeedsAttention(j.status, stage)) continue
    const c = claims.get(j.id) ?? null
    const next = settings.nextSteps ? effectiveNextStep({ stage, enteredOn: entered.get(j.id) ?? null, manual: c ? { step: c.next_step, dueOn: c.next_due_on, setOn: c.next_step_set_on } : null, settings, today }) : null
    const sentOn = c?.package_sent_at ? ymdInZone(new Date(c.package_sent_at), tz) : null
    const followOn = c?.package_followup_at ? ymdInZone(new Date(c.package_followup_at), tz) : null
    const pkg = packageFollowUpDue({ stage, sentOn, followUpOn: followOn, today, everyDays: settings.packageEnabled ? settings.packageReminderDays : 0 })
    const reasons = claimQueueReasons({ stage, next, package: pkg })
    if (reasons.length === 0) continue
    out.push({ jobId: j.id, jobNumber: j.job_number ?? '', address: j.address_text, stage, reasons, manualStep: next?.source === 'manual' ? next.step : null, overdueDays: next?.overdueDays ?? 0 })
  }
  out.sort((a, b) => b.overdueDays - a.overdueDays)
  return { rows: out.slice(0, cap), count: out.length }
}
