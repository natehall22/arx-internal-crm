/**
 * Insurance claims: server reads and writes (service client, every query company-scoped through orgDb).
 * Rules live in lib/insurance-claims/rules.ts. Every read tolerates the migration not being applied (202612010130):
 * no table = "not set up yet", never an error page, and a company's existing insurance fields keep working.
 *
 * Money: invoices are made through createCustomAmountInvoice (lib/invoices.ts) as billing of the contract. Nothing here touches
 * the sale amount, the commission base or paid-in-full.
 */
import { randomUUID } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz'
import { orgDb } from '@/lib/supabase/org-db'
import { isMissingTable } from '@/lib/supabase/errors'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { ymdInZone } from '@/lib/payroll-week-schedule'
import { computeInvoiceBalance, createCustomAmountInvoice } from '@/lib/invoices'
import { isTimeAndMaterialsJob } from '@/lib/job-commission-base'
import { getCalendarClient } from '@/lib/calendar/connection'
import { syncAdjusterMeetingToGoogle } from '@/lib/adjuster-meeting-calendar'
import { normalizeAdjusterMeetingDuration } from '@/lib/adjuster-meeting'
import { calendarSendUpdates } from '@/lib/demo-org'
import type { InsuranceStage } from '@/lib/types/database'
import {
  CLAIM_INVOICE_KINDS,
  CLAIM_STAGE_LABELS,
  CLOSED_STAGES,
  INSURANCE_CLAIMS_SETTINGS_KEY,
  claimInvoiceLine,
  claimMoney,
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
  'id, job_id, next_step, next_due_on, next_step_set_on, next_step_set_by, deductible_cents, supplement_requested_cents, adjuster_email, mortgage_company, mortgage_check_status, mortgage_check_updated_at, adjuster_meeting_at, adjuster_meeting_minutes, adjuster_meeting_user_id, adjuster_meeting_event_id, adjuster_meeting_sync_error, package_sending_at, package_sent_at, package_sent_by, package_sent_to, package_followup_at, updated_at'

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
  adjuster_meeting_at: string | null
  adjuster_meeting_minutes: number | null
  adjuster_meeting_user_id: string | null
  adjuster_meeting_event_id: string | null
  adjuster_meeting_sync_error: string | null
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
}

const JOB_COLS = 'id, job_number, status, job_source, insurance_stage, acv_amount, depreciation_amount, supplement_amount, claim_number, insurance_company, address_text, customer_id, project_id'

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
  const { data: inv } = await admin.from('job_invoices').select('id, invoice_number, status, total_cents').in('id', links.map((l) => l.invoice_id as string)).eq('job_id', jobId)
  const byId = new Map(((inv ?? []) as { id: string; invoice_number: string; status: string; total_cents: number }[]).map((i) => [i.id, i]))
  const out: ClaimStepInvoice[] = []
  for (const l of links) {
    const i = byId.get(l.invoice_id as string)
    if (!i || !(CLAIM_INVOICE_KINDS as readonly string[]).includes(l.kind)) continue
    let paid = 0
    if (i.status !== 'void') {
      try {
        paid = (await computeInvoiceBalance(admin, i.id)).applied_cents
      } catch {
        paid = 0
      }
    }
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
  settings: { nextSteps: boolean; packageReminderDays: number }
  claimNumber: string | null
  insuranceCompany: string | null
  adjusterEmail: string | null
  mortgage: { company: string | null; status: string | null } | null
  meeting: { at: string; minutes: number; userId: string | null; userName: string | null; syncError: string | null; localDate: string; localTime: string } | null
  package: { sentAt: string | null; sentTo: string | null; followUpDue: boolean; daysSince: number; sending: boolean }
  timeZone: string
  /** Money parts: null when the viewer may not see job billing. */
  money: (ClaimMoney & { deductibleCents: number | null; supplementRequestedCents: number | null; invoices: ClaimStepInvoice[] }) | null
}

export async function loadClaimView(admin: SupabaseClient, orgId: string, jobId: string, opts: { canBill: boolean; now?: Date }): Promise<ClaimView | null> {
  const job = await loadClaimJob(admin, orgId, jobId)
  if (!job) return null
  const [tz, settings, claim] = await Promise.all([loadOrgTimeZone(admin, orgId), loadClaimSettings(admin, orgId), loadClaimRow(admin, orgId, jobId)])
  const today = ymdInZone(opts.now ?? new Date(), tz)
  const enteredMap = await loadStageEnteredOn(admin, orgId, [{ id: job.id, stage: job.insurance_stage }], tz).catch(() => new Map<string, string>())
  const enteredOn = enteredMap.get(job.id) ?? null
  const row = claim.row
  const next = settings.nextSteps
    ? effectiveNextStep({ stage: job.insurance_stage, enteredOn, manual: row ? { step: row.next_step, dueOn: row.next_due_on, setOn: row.next_step_set_on } : null, settings, today })
    : null
  let meeting: ClaimView['meeting'] = null
  if (row?.adjuster_meeting_at) {
    let userName: string | null = null
    if (row.adjuster_meeting_user_id) {
      const { data: u } = await orgDb(admin, orgId).from('users').select('full_name').eq('id', row.adjuster_meeting_user_id).maybeSingle()
      userName = (u as { full_name?: string } | null)?.full_name ?? null
    }
    const at = new Date(row.adjuster_meeting_at)
    meeting = {
      at: row.adjuster_meeting_at,
      minutes: row.adjuster_meeting_minutes ?? 60,
      userId: row.adjuster_meeting_user_id,
      userName,
      syncError: row.adjuster_meeting_sync_error,
      localDate: formatInTimeZone(at, tz, 'yyyy-MM-dd'),
      localTime: formatInTimeZone(at, tz, 'HH:mm'),
    }
  }
  const sentOn = row?.package_sent_at ? ymdInZone(new Date(row.package_sent_at), tz) : null
  const followOn = row?.package_followup_at ? ymdInZone(new Date(row.package_followup_at), tz) : null
  const pkg = packageFollowUpDue({ stage: job.insurance_stage, sentOn, followUpOn: followOn, today, everyDays: settings.packageReminderDays })
  let money: ClaimView['money'] = null
  if (opts.canBill) {
    const invoices = await loadClaimInvoices(admin, orgId, jobId).catch(() => [] as ClaimStepInvoice[])
    const byKind: Partial<Record<ClaimInvoiceKind, ClaimInvoiceFacts>> = {}
    for (const i of invoices) byKind[i.kind] = i
    const m = claimMoney({ stage: job.insurance_stage, acvAmount: job.acv_amount, supplementAmount: job.supplement_amount, depreciationAmount: job.depreciation_amount, deductibleCents: row?.deductible_cents ?? null, invoices: byKind })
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
    settings: { nextSteps: settings.nextSteps, packageReminderDays: settings.packageReminderDays },
    claimNumber: job.claim_number,
    insuranceCompany: job.insurance_company,
    adjusterEmail: row?.adjuster_email ?? null,
    mortgage: row && (row.mortgage_company || row.mortgage_check_status) ? { company: row.mortgage_company, status: row.mortgage_check_status } : null,
    meeting,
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
  | { ok: false; status: number; error: string }

export async function createStageInvoice(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  jobId: string,
  kind: ClaimInvoiceKind,
  amountOverrideCents: number | null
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
    const invoice = await createCustomAmountInvoice(admin, jobId, userId, amountCents, claimInvoiceLine(kind, job.claim_number))
    await db.from('job_claim_invoices').update({ invoice_id: invoice.id }).eq('id', linkId as string)
    return { ok: true, invoiceId: invoice.id, number: invoice.invoice_number, amountCents }
  } catch (e) {
    await db.from('job_claim_invoices').delete().eq('id', linkId as string).is('invoice_id', null)
    return { ok: false, status: 400, error: e instanceof Error ? e.message : 'Could not make the invoice' }
  }
}

function kindLabel(kind: ClaimInvoiceKind): string {
  return kind === 'acv' ? 'ACV' : kind === 'deductible' ? 'Deductible' : kind === 'supplement' ? 'Supplement' : 'Final'
}

// ── Adjuster meeting: a date on the claim + a calendar event (never a scheduled_appointments row) ─────────────────────

export async function closerForJob(admin: SupabaseClient, orgId: string, job: ClaimJob): Promise<string | null> {
  if (!job.project_id) return null
  const { data: p } = await orgDb(admin, orgId).from('projects').select('opportunity_id').eq('id', job.project_id).maybeSingle()
  const oppId = (p as { opportunity_id?: string | null } | null)?.opportunity_id
  if (!oppId) return null
  const { data: o } = await orgDb(admin, orgId).from('opportunities').select('owner_user_id').eq('id', oppId).maybeSingle()
  return (o as { owner_user_id?: string | null } | null)?.owner_user_id ?? null
}

export async function bookAdjusterMeeting(
  admin: SupabaseClient,
  orgId: string,
  actor: { id: string; full_name?: string | null },
  jobId: string,
  input: { date: string; time: string; minutes?: unknown; attendeeUserId?: string | null; version: string | null }
): Promise<{ ok: true; syncError: string | null } | { ok: false; status: number; error: string }> {
  if (!YMD_RE.test(input.date) || !/^\d{2}:\d{2}$/.test(input.time)) return { ok: false, status: 400, error: 'Pick a date and time' }
  const job = await loadClaimJob(admin, orgId, jobId)
  if (!job || job.job_source !== 'insurance' || job.status === LIVE_JOB_STATUS_NOT) return { ok: false, status: 404, error: 'Job not found' }
  const tz = await loadOrgTimeZone(admin, orgId)
  const at = fromZonedTime(`${input.date}T${input.time}:00`, tz)
  if (Number.isNaN(at.getTime())) return { ok: false, status: 400, error: 'Pick a real date and time' }
  const minutes = normalizeAdjusterMeetingDuration(input.minutes)
  const attendeeId = input.attendeeUserId || (await closerForJob(admin, orgId, job)) || actor.id
  const { data: att } = await orgDb(admin, orgId).from('users').select('id, full_name').eq('id', attendeeId).eq('active', true).maybeSingle()
  if (!att) return { ok: false, status: 400, error: 'That person is not an active user' }

  const { row, ready } = await loadClaimRow(admin, orgId, jobId)
  if (!ready) return { ok: false, status: 409, error: 'Claim tracking is not set up yet' } // roofing-ok: insurance-gated
  // Moving a meeting keeps its calendar event (updated in place); a different person starts a fresh event.
  const keepEvent = row?.adjuster_meeting_user_id === attendeeId ? row.adjuster_meeting_event_id : null
  const saved = await saveMeetingFields(admin, orgId, jobId, { at: at.toISOString(), minutes, userId: attendeeId, eventId: keepEvent, error: null }, input.version, row)
  if (!saved.ok) return saved
  // The meeting is saved first and never rolled back: a calendar failure is shown on the card with the reason.
  const eventIdentity = randomUUID()
  const customerName = await customerNameFor(admin, orgId, job.customer_id)
  const result = await syncAdjusterMeetingToGoogle(
    {
      getClient: (userId) => getCalendarClient(admin, userId),
      getTimezone: async () => tz,
      formatLocal: (d, zone) => formatInTimeZone(d, zone, "yyyy-MM-dd'T'HH:mm:ss"),
      createEvent: async (client, event, calendarId, sendUpdates) => client.createEvent(event, calendarId, await calendarSendUpdates(admin, orgId, sendUpdates)),
      updateEvent: (client, eventId, event) => client.updateEvent(eventId, event),
      getUserEmail: async (userId) => {
        const { data } = await orgDb(admin, orgId).from('users').select('email').eq('id', userId).eq('active', true).maybeSingle()
        return (data as { email?: string | null } | null)?.email ?? null
      },
      saveSuccess: async (_id, eventId) => {
        await orgDb(admin, orgId).from('job_insurance_claims').update({ adjuster_meeting_event_id: eventId, adjuster_meeting_sync_error: null }).eq('job_id', jobId)
      },
      saveFailure: async (_id, message, knownEventId) => {
        await orgDb(admin, orgId).from('job_insurance_claims').update({ adjuster_meeting_sync_error: message, ...(knownEventId ? { adjuster_meeting_event_id: knownEventId } : {}) }).eq('job_id', jobId)
      },
    },
    {
      appointmentId: eventIdentity,
      attendeeUserId: attendeeId,
      bookerUserId: actor.id === attendeeId ? null : actor.id,
      scheduledForIso: at.toISOString(),
      durationMinutes: minutes,
      customerName,
      address: job.address_text,
      bookedByName: actor.full_name ?? null,
      existingEventId: keepEvent,
    }
  )
  return { ok: true, syncError: result.ok ? null : result.error }
}

async function customerNameFor(admin: SupabaseClient, orgId: string, customerId: string | null): Promise<string> {
  if (!customerId) return 'Customer'
  const { data } = await orgDb(admin, orgId).from('customers').select('name').eq('id', customerId).maybeSingle()
  return (data as { name?: string | null } | null)?.name || 'Customer'
}

async function saveMeetingFields(
  admin: SupabaseClient,
  orgId: string,
  jobId: string,
  m: { at: string | null; minutes: number | null; userId: string | null; eventId: string | null; error: string | null },
  version: string | null,
  row: ClaimRow | null
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const set = { adjuster_meeting_at: m.at, adjuster_meeting_minutes: m.minutes, adjuster_meeting_user_id: m.userId, adjuster_meeting_event_id: m.eventId, adjuster_meeting_sync_error: m.error, updated_at: new Date().toISOString() }
  const db = orgDb(admin, orgId)
  if (!row) {
    const { error } = await db.from('job_insurance_claims').insert({ job_id: jobId, ...set })
    if (error) return error.code === '23505' ? { ok: false, status: 409, error: 'This claim was just changed. Reload and try again.' } : (() => { throw new Error(error.message) })() // roofing-ok: insurance-gated
    return { ok: true }
  }
  if (version && version !== row.updated_at) return { ok: false, status: 409, error: 'This claim was changed by someone else. Reload and try again.' } // roofing-ok: insurance-gated
  const { data, error } = await db.from('job_insurance_claims').update(set).eq('id', row.id).eq('updated_at', row.updated_at).select('id')
  if (error) throw new Error(error.message)
  if (!data || data.length === 0) return { ok: false, status: 409, error: 'This claim was changed by someone else. Reload and try again.' } // roofing-ok: insurance-gated
  return { ok: true }
}

/** Take the meeting off the claim and delete its calendar event (best effort; the claim is cleared either way). */
export async function clearAdjusterMeeting(admin: SupabaseClient, orgId: string, jobId: string, version: string | null): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const { row, ready } = await loadClaimRow(admin, orgId, jobId)
  if (!ready || !row?.adjuster_meeting_at) return { ok: true }
  const saved = await saveMeetingFields(admin, orgId, jobId, { at: null, minutes: null, userId: null, eventId: null, error: null }, version, row)
  if (!saved.ok) return saved
  if (row.adjuster_meeting_event_id && row.adjuster_meeting_user_id) {
    try {
      const client = await getCalendarClient(admin, row.adjuster_meeting_user_id)
      if (client) await client.deleteEvent(row.adjuster_meeting_event_id, 'primary', await calendarSendUpdates(admin, orgId, 'none'))
    } catch (e) {
      console.warn('insurance claim: calendar event not deleted', e)
    }
  }
  return { ok: true }
}

// ── Queues (Today "Needs you" + morning email) ──────────────────────────────────────────────────────────────────────

export type ClaimQueueRow = { jobId: string; jobNumber: string; address: string | null; stage: InsuranceStage; reasons: { kind: 'next_step' | 'package'; text: string }[]; manualStep: string | null; overdueDays: number }

/** Open insurance claims that need a person today. Company-wide; the caller adds scope. Empty when the switch for next steps is off. */
export async function loadClaimQueueRows(admin: SupabaseClient, orgId: string, now = new Date(), cap = 25): Promise<{ rows: ClaimQueueRow[]; count: number }> {
  const [tz, settings] = await Promise.all([loadOrgTimeZone(admin, orgId), loadClaimSettings(admin, orgId)])
  if (!settings.nextSteps && settings.packageReminderDays <= 0) return { rows: [], count: 0 }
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
  const jobs = ((data ?? []) as { id: string; job_number: string | null; address_text: string | null; insurance_stage: string }[]).filter((j) => isClaimStage(j.insurance_stage))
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
    const c = claims.get(j.id) ?? null
    const next = settings.nextSteps ? effectiveNextStep({ stage, enteredOn: entered.get(j.id) ?? null, manual: c ? { step: c.next_step, dueOn: c.next_due_on, setOn: c.next_step_set_on } : null, settings, today }) : null
    const sentOn = c?.package_sent_at ? ymdInZone(new Date(c.package_sent_at), tz) : null
    const followOn = c?.package_followup_at ? ymdInZone(new Date(c.package_followup_at), tz) : null
    const pkg = packageFollowUpDue({ stage, sentOn, followUpOn: followOn, today, everyDays: settings.packageReminderDays })
    const reasons = claimQueueReasons({ stage, next, package: pkg })
    if (reasons.length === 0) continue
    out.push({ jobId: j.id, jobNumber: j.job_number ?? '', address: j.address_text, stage, reasons, manualStep: next?.source === 'manual' ? next.step : null, overdueDays: next?.overdueDays ?? 0 })
  }
  out.sort((a, b) => b.overdueDays - a.overdueDays)
  return { rows: out.slice(0, cap), count: out.length }
}

export type MeetingQueueRow = { jobId: string; jobNumber: string; address: string | null; whenText: string; userId: string | null }

/** Adjuster meetings from the start of today through the next 7 days (company zone). `userId` limits to one person's meetings. */
export async function loadMeetingRows(admin: SupabaseClient, orgId: string, now = new Date(), opts: { userId?: string; cap?: number } = {}): Promise<{ rows: MeetingQueueRow[]; count: number }> {
  const tz = await loadOrgTimeZone(admin, orgId)
  const today = ymdInZone(now, tz)
  const start = fromZonedTime(`${today}T00:00:00`, tz)
  const end = new Date(start.getTime() + 8 * 86_400_000)
  let q = orgDb(admin, orgId)
    .from('job_insurance_claims')
    .select('job_id, adjuster_meeting_at, adjuster_meeting_user_id', { count: 'exact' })
    .gte('adjuster_meeting_at', start.toISOString())
    .lt('adjuster_meeting_at', end.toISOString())
    .order('adjuster_meeting_at')
    .limit(opts.cap ?? 25)
  if (opts.userId) q = q.eq('adjuster_meeting_user_id', opts.userId)
  const { data, error, count } = await q
  if (error) {
    if (isMissingTable(error)) return { rows: [], count: 0 }
    throw new Error(`meetings read failed: ${error.message}`)
  }
  const claims = (data ?? []) as { job_id: string; adjuster_meeting_at: string; adjuster_meeting_user_id: string | null }[]
  if (claims.length === 0) return { rows: [], count: 0 }
  const { data: jobs } = await orgDb(admin, orgId).from('production_jobs').select('id, job_number, address_text, status').in('id', claims.map((c) => c.job_id))
  const byId = new Map(((jobs ?? []) as { id: string; job_number: string | null; address_text: string | null; status: string }[]).map((j) => [j.id, j]))
  const rows: MeetingQueueRow[] = []
  for (const c of claims) {
    const j = byId.get(c.job_id)
    if (!j || j.status === LIVE_JOB_STATUS_NOT) continue
    const at = new Date(c.adjuster_meeting_at)
    const day = formatInTimeZone(at, tz, 'yyyy-MM-dd')
    const t = formatInTimeZone(at, tz, 'h:mm a')
    rows.push({ jobId: c.job_id, jobNumber: j.job_number ?? '', address: j.address_text, whenText: day === today ? `today ${t}` : `${formatInTimeZone(at, tz, 'EEE MMM d')} ${t}`, userId: c.adjuster_meeting_user_id })
  }
  return { rows, count: rows.length }
}
