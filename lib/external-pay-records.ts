/**
 * Pay made OUTSIDE the CRM (table `external_pay_records`, migration 202612170010). THE one writer (add / void) and reader.
 *
 * - Who: an owner only (`isSuperAdmin`), the same gate as bringing a settled-outside job back (`unsettleJob`). Checked here,
 *   inside the function, so every door (the job page card, a future upload, the AI connector) gets the same answer.
 * - Every id is this company's: the job and the person are loaded org-scoped; another company's id answers 404 like a missing one.
 * - Audited like the other owner money actions: a `payroll_override_audit` row ('external_payment_add' / 'external_payment_void')
 *   is written FIRST; if the payment write then fails the audit row is removed (the `unsettleJob` pattern).
 * - A double tap / retry is one row: the caller sends an idempotency key, backed by a partial unique index; a repeat answers the
 *   row already saved.
 * - "No commission was paid on this job" (`setNoCommission`) is the other answer an owner can record on a settled-outside job: it is
 *   the job's settled-outside reason, which the profit reader takes as $0. Audited the same way and can be taken back.
 * - Void, never delete (a DB trigger refuses deletes and every other edit).
 * - Two readers: job profit (lib/job-commission-actual.ts) and a person's year for the accountant (`outsidePayOfYear`, lib/pay-year.ts).
 * - NOT CRM payroll: nothing here touches pay weeks, pay lines or PAY_LINE_SOURCES. Profit reads it through
 *   lib/job-commission-actual.ts (kind 'commission' only).
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { randomUUID } from 'crypto'

import { loadCrmPaidCents, loadOutsideCommissionCents } from '@/lib/job-commission-actual'
import { isNoCommissionReason, NO_COMMISSION_REASON } from '@/lib/job-commission-actual-shared'
import { ymdInZone } from '@/lib/payroll-week-schedule'
import { isSuperAdmin, type SuperAdminProfile } from '@/lib/super-admin'
import { orgDb } from '@/lib/supabase/org-db'
import { isMissingTable } from '@/lib/supabase/errors'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import { orgTimeZone } from '@/lib/timezone'

export const EXTERNAL_PAY_KINDS = ['commission', 'bonus', 'other'] as const
export type ExternalPayKind = (typeof EXTERNAL_PAY_KINDS)[number]

export type ExternalPayRecord = {
  id: string
  job_id: string | null
  user_id: string | null
  payee_name: string | null
  amount: number
  paid_on: string
  kind: ExternalPayKind
  note: string | null
  source: 'manual' | 'import'
  created_at: string
  voided_at: string | null
  void_reason: string | null
}

export type ExternalPayActor = NonNullable<SuperAdminProfile> & { id: string; org_id: string }
export type ExternalPayResult<T> = { ok: true; value: T } | { ok: false; status: number; error: string; code?: 'crm_already_paid'; crmPaidCents?: number }

const COLUMNS = 'id, job_id, user_id, payee_name, amount, paid_on, kind, note, source, created_at, voided_at, void_reason'
const MAX_NOTE = 500
const MAX_KEY = 200
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const YMD = /^\d{4}-\d{2}-\d{2}$/
const KEY_CHECK_FAILED = 'Could not check whether this payment was already saved. Nothing was saved; try again.'
const NOT_READY = 'Outside payments are not switched on yet (the database update has not been applied).'

const fail = (status: number, error: string) => ({ ok: false as const, status, error })

/** The one "who may add / void / see outside payments" rule. The card's visibility uses this too. */
export function mayManageExternalPay(profile: SuperAdminProfile): boolean {
  return isSuperAdmin(profile)
}

/** Amount in dollars → cents, or null when it is not a positive amount with at most two decimals under $1,000,000. */
export function parseExternalPayAmount(raw: unknown): number | null {
  const text = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.replace(/[$,\s]/g, '') : ''
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null
  const cents = Math.round(Number(text) * 100)
  return cents > 0 && cents < 100_000_000 ? cents : null
}

/** A real calendar day, not before 2000 and not after today in the COMPANY's time zone (`timeZone` = orgs.timezone). */
export function validPaidOn(raw: unknown, now: Date, timeZone: string): string | null {
  if (typeof raw !== 'string' || !YMD.test(raw)) return null
  const d = new Date(`${raw}T00:00:00Z`)
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw) return null
  if (raw < '2000-01-01') return null
  return raw <= ymdInZone(now, orgTimeZone(timeZone)) ? raw : null
}

async function companyTimeZone(admin: SupabaseClient, orgId: string): Promise<string> {
  const { data } = await admin.from('orgs').select('timezone').eq('id', orgId).maybeSingle()
  return orgTimeZone((data as { timezone?: unknown } | null)?.timezone)
}

async function loadJob(admin: SupabaseClient, orgId: string, jobId: string) {
  if (!UUID.test(jobId)) return null
  const { data } = await orgDb(admin, orgId).from('production_jobs').select('id, job_number, payroll_settled_externally_at, settled_externally_reason').eq('id', jobId).maybeSingle()
  return (data as { id: string; job_number: string | null; payroll_settled_externally_at: string | null; settled_externally_reason: string | null } | null) ?? null
}

/** The job's outside payments (voided ones included, newest first). Owners only. */
export async function listExternalPayments(admin: SupabaseClient, actor: ExternalPayActor, jobId: string): Promise<ExternalPayResult<{ records: ExternalPayRecord[]; ready: boolean; crmPaidCents: number; settledReason: string | null; noCommission: boolean }>> {
  if (!mayManageExternalPay(actor)) return fail(403, 'Only an owner can see this.')
  const job = await loadJob(admin, actor.org_id, jobId)
  if (!job) return fail(404, 'Job not found')
  const { data, error } = await orgDb(admin, actor.org_id)
    .from('external_pay_records')
    .select(COLUMNS)
    .eq('job_id', job.id)
    .order('paid_on', { ascending: false })
    .order('created_at', { ascending: false })
  // What the CRM itself already paid on the job (pay lines + applied commission changes): many settled jobs were paid through the CRM.
  const crm = await loadCrmPaidCents(admin, actor.org_id, [job.id])
  if (crm.failed) return fail(500, 'Could not load what the CRM already paid on this job.')
  const crmPaidCents = crm.paid.get(job.id) ?? 0
  // "No commission was paid" is not shown once commission is on the job: the money wins, on this card as in profit.
  const saysNone = !!job.payroll_settled_externally_at && isNoCommissionReason(job.settled_externally_reason)
  const paidAnyway = crm.paid.has(job.id) || ((data ?? []) as ExternalPayRecord[]).some((r) => r.kind === 'commission' && !r.voided_at)
  const decision = { settledReason: saysNone && paidAnyway ? null : job.settled_externally_reason ?? null, noCommission: saysNone && !paidAnyway }
  if (error) {
    if (isMissingTable(error)) return { ok: true, value: { records: [], ready: false, crmPaidCents, ...decision } }
    return fail(500, 'Could not load the payments.')
  }
  return { ok: true, value: { records: ((data ?? []) as ExternalPayRecord[]).map((r) => ({ ...r, amount: Number(r.amount) })), ready: true, crmPaidCents, ...decision } }
}

/**
 * Every live outside payment of a calendar year, by the day it was paid. For the year by person only (never a pay week, stub, export or My
 * pay). Owners only, like everything here: null for anyone else. No table yet = none. A failed read throws.
 */
export async function outsidePayOfYear(admin: SupabaseClient, orgId: string, viewer: SuperAdminProfile, year: number): Promise<Array<Pick<ExternalPayRecord, 'id' | 'job_id' | 'user_id' | 'payee_name' | 'amount' | 'paid_on'>> | null> {
  if (!mayManageExternalPay(viewer)) return null
  try {
    return await fetchSupabaseAllPages((from, to) => orgDb(admin, orgId).from('external_pay_records').select('id, job_id, user_id, payee_name, amount, paid_on').is('voided_at', null).gte('paid_on', `${year}-01-01`).lte('paid_on', `${year}-12-31`).order('id').range(from, to))
  } catch (e) {
    if (isMissingTable(e as { code?: string })) return []
    throw e
  }
}

/** Whether the company has any live outside payment in a year. A yes or no and nothing else, so a viewer who may not see them can be told something is left out. */
export async function hasOutsidePayInYear(admin: SupabaseClient, orgId: string, year: number): Promise<boolean> {
  const { data, error } = await orgDb(admin, orgId).from('external_pay_records').select('id').is('voided_at', null).gte('paid_on', `${year}-01-01`).lte('paid_on', `${year}-12-31`).limit(1)
  if (error && !isMissingTable(error)) throw error
  return (data?.length ?? 0) > 0
}

export type AddExternalPaymentInput = {
  jobId: string
  userId: string
  amount: unknown
  paidOn: unknown
  kind: unknown
  note?: unknown
  idempotencyKey: unknown
  /** The owner saw "The CRM already paid $X" and chose to add commission anyway. */
  confirmCrmPaid?: unknown
}

/** Record one outside payment to one person on one job (the screen's "Add a payment"). */
export async function addExternalPayment(admin: SupabaseClient, actor: ExternalPayActor, input: AddExternalPaymentInput, now: Date = new Date()): Promise<ExternalPayResult<{ record: ExternalPayRecord; repeated: boolean }>> {
  if (!mayManageExternalPay(actor)) return fail(403, 'Only an owner can do this.')
  const orgId = actor.org_id
  const db = orgDb(admin, orgId)

  const key = typeof input.idempotencyKey === 'string' ? input.idempotencyKey.trim() : ''
  if (!key || key.length > MAX_KEY) return fail(400, 'Missing form key. Reload the page and try again.')
  const cents = parseExternalPayAmount(input.amount)
  if (cents == null) return fail(400, 'Enter an amount, like 463.10.')
  const paidOn = validPaidOn(input.paidOn, now, await companyTimeZone(admin, orgId))
  if (!paidOn) return fail(400, 'Pick the day it was paid (not in the future).')
  const kind = EXTERNAL_PAY_KINDS.find((k) => k === input.kind)
  if (!kind) return fail(400, 'Pick what it was for.')
  const note = typeof input.note === 'string' ? input.note.trim().slice(0, MAX_NOTE) || null : null

  const job = await loadJob(admin, orgId, input.jobId)
  if (!job) return fail(404, 'Job not found')
  if (typeof input.userId !== 'string' || !UUID.test(input.userId)) return fail(400, 'Pick who was paid.')
  const { data: person } = await db.from('users').select('id, full_name').eq('id', input.userId).maybeSingle()
  if (!person) return fail(404, 'Person not found')

  // A repeat of a submit that already saved (double tap, retry after a lost answer): answer the saved row, write nothing.
  const existing = await findByKey(admin, orgId, key)
  if (existing === 'not_ready') return fail(409, NOT_READY)
  if (existing === 'failed') return fail(503, KEY_CHECK_FAILED)
  if (existing) return sameSubmit(existing, job.id, input.userId, cents, paidOn, kind)

  // Commission on a job the CRM already paid: most likely a double count. Only with the owner's explicit confirm. Fails closed.
  // An override is written into the audit row (confirmCrmPaid + what the CRM had paid).
  let overrideCrmPaidCents: number | null = null
  if (kind === 'commission') {
    const crm = await loadCrmPaidCents(admin, orgId, [job.id])
    if (crm.failed) return fail(503, 'Could not check what the CRM already paid on this job. Nothing was saved; try again.')
    const crmPaidCents = crm.paid.get(job.id)
    if (crmPaidCents != null && input.confirmCrmPaid !== true) {
      return { ok: false, status: 409, code: 'crm_already_paid', crmPaidCents, error: `The CRM already paid $${(crmPaidCents / 100).toFixed(2)} in commission on this job. Add more anyway?` }
    }
    if (crmPaidCents != null) overrideCrmPaidCents = crmPaidCents
  }

  const id = randomUUID()
  const row = { id, job_id: job.id, user_id: input.userId, payee_name: null, amount: cents / 100, paid_on: paidOn, kind, note, source: 'manual', idempotency_key: key, created_by: actor.id }
  const audit = await writeAudit(admin, orgId, actor.id, job.id, 'external_payment_add', `Paid outside the CRM: ${(person as { full_name?: string | null }).full_name || 'someone'} $${(cents / 100).toFixed(2)} on ${paidOn}`, null, { ...row, idempotency_key: undefined, ...(overrideCrmPaidCents != null ? { confirmCrmPaid: true, crm_paid_cents: overrideCrmPaidCents } : {}) })
  if (!audit.ok) return audit

  const { data, error } = await db.from('external_pay_records').insert(row).select(COLUMNS).single()
  if (error || !data) {
    await removeAudit(admin, orgId, audit.value)
    if (error?.code === '23505') {
      // Two taps at the same instant: the other one saved it.
      const again = await findByKey(admin, orgId, key)
      if (again && again !== 'not_ready' && again !== 'failed') return sameSubmit(again, job.id, input.userId, cents, paidOn, kind)
      if (again === 'failed') return fail(503, KEY_CHECK_FAILED)
    }
    if (isMissingTable(error)) return fail(409, NOT_READY)
    console.error('addExternalPayment insert failed', error)
    return fail(500, 'Could not save. Nothing changed.')
  }
  return { ok: true, value: { record: { ...(data as ExternalPayRecord), amount: Number((data as ExternalPayRecord).amount) }, repeated: false } }
}

/** Void one outside payment (reason required). Voided payments stay on record and stop counting in profit. */
export async function voidExternalPayment(admin: SupabaseClient, actor: ExternalPayActor, input: { recordId: string; jobId: string; reason: unknown }): Promise<ExternalPayResult<{ record: ExternalPayRecord }>> {
  if (!mayManageExternalPay(actor)) return fail(403, 'Only an owner can do this.')
  const orgId = actor.org_id
  const db = orgDb(admin, orgId)
  const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, MAX_NOTE) : ''
  if (!reason) return fail(400, 'Say why this payment is being voided.')
  const job = await loadJob(admin, orgId, input.jobId)
  if (!job) return fail(404, 'Job not found')
  if (!UUID.test(input.recordId)) return fail(404, 'Payment not found')

  const { data: found, error: readError } = await db.from('external_pay_records').select(COLUMNS).eq('id', input.recordId).eq('job_id', job.id).maybeSingle()
  if (readError) return isMissingTable(readError) ? fail(409, NOT_READY) : fail(500, 'Could not load the payment.')
  if (!found) return fail(404, 'Payment not found')
  const record = found as ExternalPayRecord
  if (record.voided_at) return fail(409, 'This payment is already voided.')

  const voidedAt = new Date().toISOString()
  const audit = await writeAudit(admin, orgId, actor.id, job.id, 'external_payment_void', reason, { id: record.id, amount: Number(record.amount), user_id: record.user_id, paid_on: record.paid_on, kind: record.kind, voided_at: null }, { id: record.id, voided_at: voidedAt })
  if (!audit.ok) return audit

  // Conditional on still being live: a second void (two tabs) changes nothing.
  const { data, error } = await db
    .from('external_pay_records')
    .update({ voided_at: voidedAt, voided_by: actor.id, void_reason: reason })
    .eq('id', record.id)
    .is('voided_at', null)
    .select(COLUMNS)
    .maybeSingle()
  if (error || !data) {
    await removeAudit(admin, orgId, audit.value)
    if (error) console.error('voidExternalPayment update failed', error)
    return error ? fail(500, 'Could not save. Nothing changed.') : fail(409, 'This payment is already voided.')
  }
  return { ok: true, value: { record: { ...(data as ExternalPayRecord), amount: Number((data as ExternalPayRecord).amount) } } }
}

/**
 * Record (or take back) the owner's decision that NO commission was paid on a job settled outside the CRM. It is written as the job's
 * settled-outside reason, the one thing the profit reader looks at (`isNoCommissionReason`); the job stays settled, so payroll does not
 * change either way. Refused when commission is already recorded on the job or the CRM paid it. Taking it back puts the reason that was
 * there before back (from the audit row). A repeat changes nothing.
 */
export async function setNoCommission(admin: SupabaseClient, actor: ExternalPayActor, input: { jobId: string; noCommission: boolean }): Promise<ExternalPayResult<{ settledReason: string | null; noCommission: boolean }>> {
  if (!mayManageExternalPay(actor)) return fail(403, 'Only an owner can do this.')
  const orgId = actor.org_id
  const job = await loadJob(admin, orgId, input.jobId)
  if (!job) return fail(404, 'Job not found')
  if (!job.payroll_settled_externally_at) return fail(409, 'This job is not marked as settled outside the CRM.')
  const before = job.settled_externally_reason ?? null
  if (isNoCommissionReason(before) === input.noCommission) return { ok: true, value: { settledReason: before, noCommission: input.noCommission } }

  let after: string | null = NO_COMMISSION_REASON
  if (input.noCommission) {
    const [crm, outside] = await Promise.all([loadCrmPaidCents(admin, orgId, [job.id]), loadOutsideCommissionCents(admin, orgId, [job.id])])
    if (crm.failed || outside.error) return fail(503, 'Could not check what was already paid on this job. Nothing was saved; try again.')
    if (crm.paid.has(job.id)) return fail(409, `The CRM already paid $${(crm.paid.get(job.id)! / 100).toFixed(2)} in commission on this job.`)
    if (outside.cents.has(job.id)) return fail(409, `$${(outside.cents.get(job.id)! / 100).toFixed(2)} in commission paid outside the CRM is recorded on this job. Void it first.`)
  } else {
    const { data, error } = await orgDb(admin, orgId).from('payroll_override_audit').select('before_value, after_value').eq('job_id', job.id).eq('override_type', 'settle_externally').order('created_at', { ascending: false }).limit(1).maybeSingle()
    if (error) return fail(500, 'Could not read what was there before. Nothing changed.')
    const last = data as { before_value: { settled_externally_reason?: string | null } | null; after_value: { settled_externally_reason?: string | null } | null } | null
    // Set some other way (a data fix): nothing to put back, the card says "Commission was paid outside the CRM."
    after = last?.after_value?.settled_externally_reason === before ? last?.before_value?.settled_externally_reason ?? null : null
    if (isNoCommissionReason(after)) after = null
  }

  const audit = await writeAudit(admin, orgId, actor.id, job.id, 'settle_externally', input.noCommission ? NO_COMMISSION_REASON : `Taken back: ${before}`, { settled_externally_reason: before }, { settled_externally_reason: after })
  if (!audit.ok) return audit
  // Conditional on the reason read above and on the job still being settled: a change in between (two tabs, Unsettle) wins.
  const update = orgDb(admin, orgId).from('production_jobs').update({ settled_externally_reason: after }).eq('id', job.id).not('payroll_settled_externally_at', 'is', null)
  const { data: saved, error } = await (before === null ? update.is('settled_externally_reason', null) : update.eq('settled_externally_reason', before)).select('id').maybeSingle()
  if (error || !saved) {
    await removeAudit(admin, orgId, audit.value)
    if (error) console.error('setNoCommission update failed', error)
    return error ? fail(500, 'Could not save. Nothing changed.') : fail(409, 'Someone already changed this job. Reload the page.')
  }
  return { ok: true, value: { settledReason: after, noCommission: input.noCommission } }
}

/** The company's people an owner can pick as the payee (active first; deactivated people were paid too, so they stay). */
export async function loadExternalPayPeople(admin: SupabaseClient, orgId: string): Promise<Array<{ id: string; name: string; active: boolean }>> {
  const { data } = await orgDb(admin, orgId).from('users').select('id, full_name, active').order('full_name', { ascending: true })
  return ((data ?? []) as Array<{ id: string; full_name: string | null; active: boolean | null }>)
    .map((u) => ({ id: u.id, name: u.full_name || 'Unnamed', active: u.active !== false }))
    .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name))
}

async function findByKey(admin: SupabaseClient, orgId: string, key: string): Promise<ExternalPayRecord | null | 'not_ready' | 'failed'> {
  const { data, error } = await orgDb(admin, orgId).from('external_pay_records').select(COLUMNS).eq('idempotency_key', key).maybeSingle()
  if (error) {
    if (isMissingTable(error)) return 'not_ready'
    console.error('external pay: key lookup failed', error)
    return 'failed'
  }
  return data ? ({ ...(data as ExternalPayRecord), amount: Number((data as ExternalPayRecord).amount) }) : null
}

/** A key that already saved answers that row only if it is the SAME submit; a reused key with different money is refused. */
function sameSubmit(r: ExternalPayRecord, jobId: string, userId: string, cents: number, paidOn: string, kind: string): ExternalPayResult<{ record: ExternalPayRecord; repeated: boolean }> {
  const same = r.job_id === jobId && r.user_id === userId && Math.round(Number(r.amount) * 100) === cents && r.paid_on === paidOn && r.kind === kind
  if (!same) return fail(409, 'This form was already used for another payment. Close it and start again.')
  return { ok: true, value: { record: r, repeated: true } }
}

async function writeAudit(admin: SupabaseClient, orgId: string, actorId: string, jobId: string, type: 'external_payment_add' | 'external_payment_void' | 'settle_externally', reason: string, before: unknown, after: unknown): Promise<ExternalPayResult<string>> {
  const { data, error } = await orgDb(admin, orgId)
    .from('payroll_override_audit')
    .insert({ override_type: type, job_id: jobId, actor_user_id: actorId, reason, before_value: before, after_value: after })
    .select('id')
    .single()
  if (error || !data) {
    console.error('external pay audit failed', error)
    // Before the migration the audit type is not allowed yet (CHECK 23514): same plain "not ready" answer.
    return error?.code === '23514' ? fail(409, NOT_READY) : fail(500, 'Could not save (audit failed). Nothing changed.')
  }
  return { ok: true, value: (data as { id: string }).id }
}

async function removeAudit(admin: SupabaseClient, orgId: string, auditId: string) {
  const { error } = await orgDb(admin, orgId).from('payroll_override_audit').delete().eq('id', auditId)
  if (error) console.error('external pay: could not remove the audit row of a failed write', auditId, error)
}
