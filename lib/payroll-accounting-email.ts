/**
 * "Pay approved" email to the company's accounting person(s) (Nathan, 2026-12-20): when an owner approves a pay week, the people
 * picked in Pay this week → "Send approved pay to" get one email: who approved, the week, the total, how many people, each person's
 * pay, and the pay sheets (one landscape PDF per person + one combined PDF, the existing pay sheet renderer).
 *
 * ONE function sends it (`sendApprovedPayToAccounting`): the approve hook (after the Approve transaction committed), the screen's
 * Resend / "Send to accounting" button and, later, the AI connector call the same function. It checks the caller, claims the send in
 * the email ledger (`email_blast_sends`, unique per company + key + week ending: a double tap, two tabs or a retry never send twice),
 * sends, records the result and writes an audit row (in the same ledger: `ledgerAudit`, no migration). The ledger helpers (claim,
 * finish, audit, actor gate, recipients) are shared with the pay preview email (lib/payroll-pay-preview-email.ts), never copied.
 *
 * No spam (Nathan, 2026-12-20): Approve is per pay WEEK (everyone at once, owner only, one transaction), so a week is ONE email to
 * at most MAX_ACCOUNTING_RECIPIENTS addresses (all in To), never one per employee and never per person approved. Big crews: past
 * PER_PERSON_ATTACH_MAX people only the combined PDF is attached. A manual Resend is limited to one per week per RESEND_GAP_MS.
 *
 * Amounts are the payroll code's own (`loadPayWeek` → week.totals / person.total, the PAY_LINE_SOURCES definition); nothing is
 * re-added here. Email failure never touches the approval: the hook runs after the commit and swallows every error.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { validEmailOrNull } from '@/lib/company-mail'
import { financialsSwitchedOff } from '@/lib/financials-access'
import { getOrgBrand } from '@/lib/org-brand'
import { mergeOrgSettings } from '@/lib/org-settings'
import { isPayrollAdminRole } from '@/lib/payroll-admin-access'
import { formatPayrollMoney } from '@/lib/payroll-format'
import { loadPayWeek, type PayWeek } from '@/lib/payroll-pay-week'
import type { RenderedSheet } from '@/lib/payroll-pay-sheet-server'
import { dateWords } from '@/lib/pdf/pay-band'
import { getCrmEmailFrom, getMailTransport } from '@/lib/setter-email'
import { isSuperAdmin } from '@/lib/super-admin'
import { orgDb } from '@/lib/supabase/org-db'
import { formatDateTimeInTimezone, formatTimeInTimezone, orgTimeZone, ymdInZone } from '@/lib/timezone'

export const PAYROLL_ACCOUNTING_SETTINGS_KEY = 'payrollAccounting'
/** People + typed addresses together: one email, all in To. */
export const MAX_ACCOUNTING_RECIPIENTS = 5
/** Up to this many people on the week, each person's sheet is attached too; above it, only the combined PDF. */
export const PER_PERSON_ATTACH_MAX = 10
/** One manual send (Resend / Send to accounting) per week per this long. */
export const RESEND_GAP_MS = 10 * 60_000
/** Raw PDF bytes allowed with every per-person sheet (base64 adds ~37%; most mail servers stop at 20-25 MB). */
export const ATTACH_ALL_CAP_BYTES = 10 * 1024 * 1024
/** Raw PDF bytes allowed for the combined file alone; past this the email carries no attachment and says so. */
export const ATTACH_COMBINED_CAP_BYTES = 14 * 1024 * 1024
/**
 * A claim older than this with no result may be taken over by Resend. Far above every route's maxDuration (60-120 s) and Vercel's
 * waitUntil limit, so a slow send still running is never taken over (that would email twice).
 */
export const STALE_CLAIM_MS = 15 * 60_000

const LEDGER = 'email_blast_sends'
/** `recipients_sent` of a claim whose send failed (Resend may take it over). Shared with the pay preview email. */
export const LEDGER_FAILED = -1
const FAILED = LEDGER_FAILED
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type AccountingRecipients = { userIds: string[]; emails: string[] }

/** Tolerant reader of `orgs.settings.payrollAccounting`. Pure. */
export function readAccountingRecipients(settings: unknown): AccountingRecipients {
  const raw = settings && typeof settings === 'object' ? (settings as Record<string, unknown>)[PAYROLL_ACCOUNTING_SETTINGS_KEY] : null
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const userIds = Array.isArray(o.userIds) ? Array.from(new Set(o.userIds.filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)))).slice(0, MAX_ACCOUNTING_RECIPIENTS) : []
  const emails = Array.isArray(o.emails) ? Array.from(new Set(o.emails.map((x) => validEmailOrNull(x)?.toLowerCase()).filter((x): x is string => !!x))).slice(0, MAX_ACCOUNTING_RECIPIENTS - userIds.length) : []
  return { userIds, emails }
}

/** The ledger key of one approval of one week: the same week approved again (after a reopen) is a new key, so it sends again. */
export function accountingSendKey(periodId: string, lockedAt: string | null | undefined): string {
  const t = lockedAt ? new Date(lockedAt).getTime() : NaN
  return `pay_approved:${periodId}:${Number.isFinite(t) ? t : 'locked'}`
}

export type Actor = { id: string; role: string; full_name: string | null; is_super_admin: boolean | null; active: boolean | null; custom_role_id?: string | null }

export async function loadActor(admin: SupabaseClient, orgId: string, userId: string): Promise<Actor | null> {
  const { data } = await orgDb(admin, orgId).from('users').select('id, role, full_name, is_super_admin, active, custom_role_id').eq('id', userId).maybeSingle()
  return (data as Actor | null) ?? null
}

/** Payroll admins (PAYROLL_ADMIN_ROLES, never widened) and owners, from the database, and never with the money switch OFF. */
export async function canHandleAccountingPay(admin: SupabaseClient, actor: Actor | null): Promise<boolean> {
  if (!actor || actor.active === false) return false
  if (!isPayrollAdminRole(actor.role) && !isSuperAdmin(actor)) return false
  return !(await financialsSwitchedOff(admin, { id: actor.id, role: actor.role, custom_role_id: actor.custom_role_id ?? null }))
}

/**
 * The audit row, in the email ledger itself (no new table or audit type): one append-only row per send attempt or recipients change.
 * `blast_type` = `<kind>:<period or ->:<ms>:<actor>:<trigger>:<result>:<address,address…>` (the addresses it went to, or the list
 * saved; at most 5), `recipients_sent` = how many, `sent_at` = when it happened. The ms makes every row its own key.
 */
export type LedgerAuditKind = 'pay_approved_audit' | 'pay_accounting_recipients' | 'pay_preview_audit' | 'pay_preview_schedule'
export function ledgerAuditType(kind: LedgerAuditKind, input: { periodId?: string | null; at: Date; actorUserId: string; trigger: string; result: string; addresses: string[] }): string {
  return `${kind}:${input.periodId ?? '-'}:${input.at.getTime()}:${input.actorUserId}:${input.trigger}:${input.result}:${input.addresses.join(',')}`
}

export async function ledgerAudit(admin: SupabaseClient, orgId: string, kind: LedgerAuditKind, row: { periodId?: string | null; actorUserId: string; trigger: string; result: string; addresses: string[]; sendDate: string; at: Date }) {
  const { error } = await orgDb(admin, orgId).from(LEDGER).insert({
    blast_type: ledgerAuditType(kind, row),
    send_date: row.sendDate,
    recipients_sent: row.addresses.length,
    claimed_at: row.at.toISOString(),
    sent_at: row.at.toISOString(),
  })
  if (error) console.error('accounting pay: audit row not written', error)
}

export type ResolvedRecipient = { email: string; label: string; userId?: string }

/** Who gets it now: the saved people who are still active in THIS company and have an email, plus the typed addresses. */
export async function resolveRecipients(admin: SupabaseClient, orgId: string, saved: AccountingRecipients): Promise<ResolvedRecipient[]> {
  const out: ResolvedRecipient[] = []
  if (saved.userIds.length) {
    const { data } = await orgDb(admin, orgId).from('users').select('id, full_name, email, active').in('id', saved.userIds)
    for (const id of saved.userIds) {
      const u = (data ?? []).find((r: { id: string }) => r.id === id) as { id: string; full_name: string | null; email: string | null; active: boolean | null } | undefined
      const email = validEmailOrNull(u?.email)
      if (!u || u.active === false || !email) continue
      out.push({ email: email.toLowerCase(), label: (u.full_name || email).trim(), userId: u.id })
    }
  }
  for (const e of saved.emails) out.push({ email: e, label: e })
  const seen = new Set<string>()
  return out.filter((r) => (seen.has(r.email) ? false : (seen.add(r.email), true)))
}

export async function loadSavedRecipients(admin: SupabaseClient, orgId: string): Promise<AccountingRecipients> {
  const { data } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
  return readAccountingRecipients((data as { settings?: unknown } | null)?.settings)
}

/** "Becky", "Becky and Sam", "Becky, Sam and 2 more". Pure. */
export function recipientWords(labels: string[]): string {
  if (labels.length === 0) return ''
  if (labels.length === 1) return labels[0]
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`
  if (labels.length === 3) return `${labels[0]}, ${labels[1]} and ${labels[2]}`
  return `${labels[0]}, ${labels[1]} and ${labels.length - 2} more`
}

// ── Settings ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export type RecipientsView = AccountingRecipients & { people: Array<{ id: string; name: string; email: string | null }> }

/** What the settings control shows: the saved list plus everyone active in the company to pick from. Payroll admins only. */
export async function loadAccountingRecipientsView(admin: SupabaseClient, orgId: string, actorUserId: string): Promise<RecipientsView | { error: string; status: number }> {
  if (!(await canHandleAccountingPay(admin, await loadActor(admin, orgId, actorUserId)))) return { error: 'Forbidden', status: 403 }
  const [saved, { data: users }] = await Promise.all([
    loadSavedRecipients(admin, orgId),
    orgDb(admin, orgId).from('users').select('id, full_name, email, active').eq('active', true).order('full_name'),
  ])
  const people = ((users ?? []) as Array<{ id: string; full_name: string | null; email: string | null }>).map((u) => ({ id: u.id, name: u.full_name || u.email || 'No name', email: validEmailOrNull(u.email) }))
  return { ...saved, people }
}

export type SaveRecipientsResult = { ok: true; recipients: AccountingRecipients } | { ok: false; status: number; error: string }

/**
 * Save "Send approved pay to". Payroll admins (the office sets it) and owners. People must be active users of THIS company with an
 * email; typed addresses must be valid. Written only here, at path ['payrollAccounting'] (top-level writes are refused). Audited.
 */
export async function saveAccountingRecipients(admin: SupabaseClient, input: { orgId: string; actorUserId: string; userIds: unknown; emails: unknown }): Promise<SaveRecipientsResult> {
  const { orgId } = input
  const actor = await loadActor(admin, orgId, input.actorUserId)
  if (!(await canHandleAccountingPay(admin, actor))) return { ok: false, status: 403, error: 'Only payroll admins can change who gets approved pay.' }
  if (!Array.isArray(input.userIds) || !Array.isArray(input.emails)) return { ok: false, status: 400, error: 'Bad request' }
  const userIds = Array.from(new Set(input.userIds.filter((x): x is string => typeof x === 'string')))
  if (userIds.length !== input.userIds.length || userIds.some((id) => !UUID_RE.test(id))) return { ok: false, status: 400, error: 'Pick people from the list.' }
  const emails: string[] = []
  for (const raw of input.emails) {
    const trimmed = typeof raw === 'string' ? raw.trim() : ''
    if (!trimmed) continue
    const ok = validEmailOrNull(trimmed)
    if (!ok || ok !== trimmed) return { ok: false, status: 400, error: `"${trimmed.slice(0, 80)}" is not an email address.` }
    if (!emails.includes(ok.toLowerCase())) emails.push(ok.toLowerCase())
  }
  if (userIds.length + emails.length > MAX_ACCOUNTING_RECIPIENTS) return { ok: false, status: 400, error: `Pick at most ${MAX_ACCOUNTING_RECIPIENTS} people and addresses in all.` }
  const before = await loadSavedRecipients(admin, orgId)
  // Everyone's pay leaving the company: only an owner may ADD an outside (typed) address. The office picks company people and may
  // remove an address an owner added.
  if (emails.some((e) => !before.emails.includes(e)) && !isSuperAdmin(actor)) return { ok: false, status: 403, error: 'Only an owner can add an outside email address. Pick people from your company.' }
  let userEmails: string[] = []
  if (userIds.length) {
    // Company-scoped: an id from another company (or a deactivated person) is simply not found here, and the save is refused.
    const { data } = await orgDb(admin, orgId).from('users').select('id, email, active').in('id', userIds)
    const found = new Map(((data ?? []) as Array<{ id: string; email: string | null; active: boolean | null }>).map((u) => [u.id, u]))
    for (const id of userIds) {
      const u = found.get(id)
      if (!u || u.active === false) return { ok: false, status: 400, error: 'Pick active people from your company.' }
      if (!validEmailOrNull(u.email)) return { ok: false, status: 400, error: 'One of the people picked has no email address. Add it on their profile first.' }
    }
    userEmails = userIds.map((id) => (validEmailOrNull(found.get(id)!.email) as string).toLowerCase())
  }
  const recipients = { userIds, emails }
  const { error } = await mergeOrgSettings(admin, orgId, recipients, { path: [PAYROLL_ACCOUNTING_SETTINGS_KEY] })
  if (error) {
    console.error('accounting recipients save', error)
    return { ok: false, status: 500, error: 'Could not save' }
  }
  const at = new Date()
  const { data: org } = await admin.from('orgs').select('timezone').eq('id', orgId).maybeSingle()
  await ledgerAudit(admin, orgId, 'pay_accounting_recipients', { actorUserId: input.actorUserId, trigger: 'settings', result: 'saved', addresses: [...userEmails, ...emails], sendDate: ymdInZone(at, orgTimeZone((org as { timezone?: unknown } | null)?.timezone)), at })
  if (JSON.stringify(before) !== JSON.stringify(recipients)) await bellOwners(admin, orgId, actor!, [...userEmails, ...emails])
  return { ok: true, recipients }
}

/** One bell item per owner (not the one who made the change) when "Send approved pay to" changes. No email, no push. */
async function bellOwners(admin: SupabaseClient, orgId: string, actor: Actor, addresses: string[]) {
  const { data: owners } = await orgDb(admin, orgId).from('users').select('id').eq('is_super_admin', true).eq('active', true)
  const to = ((owners ?? []) as Array<{ id: string }>).map((o) => o.id).filter((id) => id !== actor.id)
  if (!to.length) return
  const title = 'Approved pay email recipients changed'
  const body = `${actor.full_name || 'Someone'} changed who gets approved pay: ${addresses.length ? addresses.join(', ') : 'no one'}.`
  const { error } = await orgDb(admin, orgId).from('notifications').insert(to.map((id) => ({ recipient_user_id: id, actor_user_id: actor.id, type: 'payroll_accounting_recipients', title, body: body.slice(0, 200), link_url: '/admin/payroll', data: { addresses } })))
  if (error) console.error('accounting recipients: bell failed', error.message)
}

// ── Ledger (claim / result) ─────────────────────────────────────────────────────────────────────────────────────────────────

export type LedgerRow = { id: string; blast_type: string; send_date: string; recipients_sent: number | null; claimed_at: string; sent_at: string | null }

type Claim = { kind: 'claimed'; rowId: string } | { kind: 'sent'; row: LedgerRow } | { kind: 'sending' }

export async function claimSend(admin: SupabaseClient, orgId: string, key: string, sendDate: string, now: Date): Promise<Claim> {
  const db = orgDb(admin, orgId)
  const ins = await db.from(LEDGER).insert({ blast_type: key, send_date: sendDate, recipients_sent: 0, claimed_at: now.toISOString() }).select('id').single()
  if (!ins.error && ins.data) return { kind: 'claimed', rowId: (ins.data as { id: string }).id }
  if (ins.error?.code !== '23505') throw ins.error ?? new Error('email ledger insert failed')
  const { data } = await db.from(LEDGER).select('id, blast_type, send_date, recipients_sent, claimed_at, sent_at').eq('blast_type', key).eq('send_date', sendDate).maybeSingle()
  const row = data as LedgerRow | null
  if (!row) return { kind: 'sending' }
  if (row.sent_at) return { kind: 'sent', row }
  const failed = Number(row.recipients_sent) === FAILED
  const stale = now.getTime() - new Date(row.claimed_at).getTime() > STALE_CLAIM_MS
  if (!failed && !stale) return { kind: 'sending' }
  // Take over a failed / abandoned claim: conditional on the claim we read, so two Resend taps can't both win.
  const { data: taken } = await db
    .from(LEDGER)
    .update({ claimed_at: now.toISOString(), recipients_sent: 0 })
    .eq('id', row.id)
    .eq('claimed_at', row.claimed_at)
    .is('sent_at', null)
    .select('id')
  return (taken ?? []).length === 1 ? { kind: 'claimed', rowId: row.id } : { kind: 'sending' }
}

/** Records the result, three tries. False = the result could not be written (the claim stays "sending", then "not confirmed"). */
export async function finishClaim(admin: SupabaseClient, orgId: string, rowId: string, result: { sent: number } | 'failed', now: Date): Promise<boolean> {
  const patch = result === 'failed' ? { recipients_sent: FAILED } : { recipients_sent: result.sent, sent_at: now.toISOString() }
  for (let i = 0; i < 3; i++) {
    try {
      const { error } = await orgDb(admin, orgId).from(LEDGER).update(patch).eq('id', rowId)
      if (!error) return true
      console.error('accounting pay: ledger result not saved', error)
    } catch (e) {
      console.error('accounting pay: ledger result not saved', e)
    }
    if (i < 2) await new Promise((r) => setTimeout(r, 200 * (i + 1)))
  }
  return false
}

// ── Email content ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export function accountingPeriodWords(week: Pick<PayWeek, 'period'>): string {
  return `${dateWords(week.period.weekStart)} – ${dateWords(week.period.weekEnding)}`
}

export function accountingSubject(week: Pick<PayWeek, 'period'>, updated: boolean): string {
  return `${updated ? 'Updated pay approved' : 'Pay approved'}: ${accountingPeriodWords(week)}`
}

export type AttachmentMode = 'all' | 'combined' | 'none'

/** The email body: plain text, short. The amounts are the week's own (week.totals, person.total). Pure. */
export function accountingBody(input: { week: Pick<PayWeek, 'period' | 'totals' | 'people'>; approverName: string; approvedAtWords: string; updated: boolean; attachments: AttachmentMode; companyName: string }): string {
  const { week } = input
  // Everyone on the week, $0 and carried balances included, so the list adds up to the total.
  const counted = week.people.filter((p) => p.total !== 0 || p.raw !== 0 || p.lines.length > 0)
  const lines = [
    input.updated ? 'This replaces the earlier "pay approved" email for this week.' : null,
    `${input.approverName} approved pay for ${accountingPeriodWords(week)} on ${input.approvedAtWords}.`,
    `Payday: ${dateWords(week.period.payDate)}`,
    `Total: ${formatPayrollMoney(week.totals.amount)} for ${week.totals.people} ${week.totals.people === 1 ? 'person' : 'people'}`,
    '',
    ...counted.map((p) => `${p.name}: ${formatPayrollMoney(p.total)}${p.raw < 0 ? ` (${formatPayrollMoney(p.raw)} carried to next week)` : ''}`),
    '',
    input.attachments === 'all'
      ? 'Attached: a pay sheet for each person and one combined file.'
      : input.attachments === 'combined'
        ? "Attached: one combined file with every person's pay sheet."
        : 'The pay sheets were too large to attach. Download them from Pay this week.',
    '',
    input.companyName,
  ]
  return lines.filter((l) => l !== null).join('\n')
}

export async function combineSheets(sheets: RenderedSheet[]): Promise<Buffer> {
  const { PDFDocument } = await import('pdf-lib')
  const out = await PDFDocument.create()
  for (const s of sheets) {
    const src = await PDFDocument.load(s.pdf)
    const pages = await out.copyPages(src, src.getPageIndices())
    for (const p of pages) out.addPage(p)
  }
  return Buffer.from(await out.save())
}

/** Which attachments fit under the caps. Pure. */
export function pickAttachmentMode(sheetBytes: number[], combinedBytes: number): AttachmentMode {
  if (sheetBytes.length > PER_PERSON_ATTACH_MAX) return combinedBytes <= ATTACH_COMBINED_CAP_BYTES ? 'combined' : 'none'
  const all = sheetBytes.reduce((a, b) => a + b, 0) + combinedBytes
  if (all <= ATTACH_ALL_CAP_BYTES) return 'all'
  if (combinedBytes <= ATTACH_COMBINED_CAP_BYTES) return 'combined'
  return 'none'
}

function combinedFilename(payDate: string): string {
  return `Pay_Sheets_All_${payDate}.pdf`
}

// ── The send ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export type AccountingSendResult =
  | { ok: true; status: 'sent'; to: string[]; updated: boolean; attachments: AttachmentMode }
  | { ok: true; status: 'already_sent' | 'sending' | 'no_recipients' }
  | { ok: false; status: number; error: string; code?: string }

/**
 * THE send. `trigger`: 'approve' (the hook right after the commit) or 'manual' (Resend / Send to accounting). Payroll admins and
 * owners only (from the database). Idempotent per approval of the week: an approval already emailed answers `already_sent`. A manual
 * send that would really send is limited to one per week per RESEND_GAP_MS (429).
 */
export async function sendApprovedPayToAccounting(
  admin: SupabaseClient,
  input: { orgId: string; periodId: string; actorUserId: string; trigger: 'approve' | 'manual'; now?: Date }
): Promise<AccountingSendResult> {
  const { orgId, periodId } = input
  const now = input.now ?? new Date()
  const actor = await loadActor(admin, orgId, input.actorUserId)
  if (!(await canHandleAccountingPay(admin, actor))) return { ok: false, status: 403, error: 'Only payroll admins can send approved pay.', code: 'forbidden' }

  const { data: period } = await orgDb(admin, orgId).from('payroll_periods').select('id, status, locked_at').eq('id', periodId).maybeSingle()
  if (!period) return { ok: false, status: 404, error: 'Week not found' }
  if (period.status !== 'locked' && period.status !== 'paid') return { ok: false, status: 409, error: 'Approve the week first', code: 'not_approved' }

  const recipients = await resolveRecipients(admin, orgId, await loadSavedRecipients(admin, orgId))
  if (recipients.length === 0) return { ok: true, status: 'no_recipients' }

  const week = await loadPayWeek(admin, orgId, now, periodId)
  const key = accountingSendKey(periodId, period.locked_at as string | null)
  if (input.trigger === 'manual') {
    const db = orgDb(admin, orgId)
    const { data: done } = await db.from(LEDGER).select('id').eq('blast_type', key).not('sent_at', 'is', null).limit(1)
    if ((done ?? []).length) return { ok: true, status: 'already_sent' }
    const since = new Date(now.getTime() - RESEND_GAP_MS).toISOString()
    const { data: recent } = await db.from(LEDGER).select('claimed_at').like('blast_type', `pay_approved_audit:${periodId}:%:manual:%`).gte('claimed_at', since).limit(1)
    if ((recent ?? []).length) return { ok: false, status: 429, error: `Sent a moment ago. Try again in ${Math.round(RESEND_GAP_MS / 60_000)} minutes.`, code: 'rate_limited' }
  }
  const claim = await claimSend(admin, orgId, key, week.period.weekEnding, now)
  if (claim.kind === 'sent') return { ok: true, status: 'already_sent' }
  if (claim.kind === 'sending') return { ok: true, status: 'sending' }

  const to = recipients.map((r) => r.email)
  let updated = false
  let attachments: AttachmentMode = 'none'
  try {
    // An earlier approval of this same week already emailed: this one is the "Updated" email.
    const { data: earlier } = await orgDb(admin, orgId).from(LEDGER).select('blast_type, sent_at').like('blast_type', `pay_approved:${periodId}:%`).not('sent_at', 'is', null)
    updated = ((earlier ?? []) as Array<{ blast_type: string }>).some((r) => r.blast_type !== key)

    if (!process.env.SMTP_HOST) throw new Error('Email is not set up on this server (SMTP).')
    const from = await getCrmEmailFrom(orgId, admin)
    if (!from) throw new Error("The company's email is not set up.")

    // Loaded only when an email is really built: the PDF libraries stay out of every approve that sends nothing.
    const { renderPaySheets } = await import('@/lib/payroll-pay-sheet-server')
    const tz = orgTimeZone(week.period.clock?.timeZone)
    const [brand, snapshot, sheets] = await Promise.all([
      getOrgBrand(admin, orgId),
      orgDb(admin, orgId).from('payroll_period_snapshots').select('locked_at, locked_by').eq('payroll_period_id', periodId).maybeSingle(),
      renderPaySheets(admin, orgId, week, { now }),
    ])
    const approverId = (snapshot?.data?.locked_by as string | null) ?? (input.trigger === 'approve' ? actor!.id : null)
    const approver = approverId === actor!.id ? actor : approverId ? await loadActor(admin, orgId, approverId) : null
    const approvedAt = (period.locked_at as string | null) ?? (snapshot?.data?.locked_at as string | null) ?? now.toISOString()

    const combined = sheets.length ? await combineSheets(sheets) : null
    attachments = combined ? pickAttachmentMode(sheets.map((s) => s.pdf.length), combined.length) : 'none'
    const files: Array<{ filename: string; content: Buffer; contentType: string }> = []
    if (attachments === 'all') for (const s of sheets) files.push({ filename: s.filename, content: s.pdf, contentType: 'application/pdf' })
    if (combined && attachments !== 'none') files.push({ filename: combinedFilename(week.period.payDate), content: combined, contentType: 'application/pdf' })

    await getMailTransport(orgId).sendMail({
      from,
      to,
      subject: accountingSubject(week, updated),
      text: accountingBody({ week, approverName: approver?.full_name?.trim() || 'An owner', approvedAtWords: formatDateTimeInTimezone(approvedAt, tz), updated, attachments, companyName: brand.name }),
      attachments: files,
    })
  } catch (e) {
    console.error('accounting pay email failed', (e as Error)?.message || e)
    await finishClaim(admin, orgId, claim.rowId, 'failed', new Date())
    await ledgerAudit(admin, orgId, 'pay_approved_audit', { periodId, actorUserId: actor!.id, trigger: input.trigger, result: 'failed', addresses: to, sendDate: week.period.weekEnding, at: now })
    return { ok: false, status: 502, error: "Couldn't send the approved pay email.", code: 'send_failed' }
  }
  // The mail went out. Nothing after this line may mark it failed (a Resend would email twice).
  const recorded = await finishClaim(admin, orgId, claim.rowId, { sent: to.length }, new Date())
  await ledgerAudit(admin, orgId, 'pay_approved_audit', { periodId, actorUserId: actor!.id, trigger: input.trigger, result: recorded ? (updated ? 'sent_updated' : 'sent') : 'sent_unrecorded', addresses: to, sendDate: week.period.weekEnding, at: now })
  return { ok: true, status: 'sent', to, updated, attachments }
}

/**
 * Fallback only, for a caller that passes no `defer`: the approve routes pass their statically imported `waitUntil`, called in the same
 * tick. Loaded lazily here because @vercel/functions pulls in a JWT library every importer of approvePayWeek must not drag in.
 */
function deferToPlatform(p: Promise<unknown>) {
  import('@vercel/functions')
    .then((m) => m.waitUntil(p))
    .catch((e) => console.error('accounting pay: waitUntil not available', e))
}

/**
 * The approve hook: runs only after `approvePayWeek` committed, and returns at once. The send runs behind the answer (`waitUntil`
 * keeps the function alive for it), so a big crew's PDFs or a slow mail server never slow, time out or fail an approval; the
 * screen shows "Sending…" until it lands. Never throws. `defer` is injectable for tests.
 */
export function afterApproveEmailAccounting(
  admin: SupabaseClient,
  input: { orgId: string; periodId: string; actorUserId: string; now?: Date },
  defer: (p: Promise<unknown>) => void = deferToPlatform
): { ok: true; status: 'pending' } {
  try {
    const send = sendApprovedPayToAccounting(admin, { ...input, trigger: 'approve' }).catch((e) => {
      console.error('accounting pay hook failed', e)
    })
    defer(send)
  } catch (e) {
    console.error('accounting pay hook not started', e)
  }
  return { ok: true, status: 'pending' }
}

// ── State for the Pay this week screen ──────────────────────────────────────────────────────────────────────────────────────

export type AccountingState = {
  /** Someone is set to get approved pay. */
  configured: boolean
  /** Who it goes to now, in words ("Becky"). */
  toWords: string
  /** For the current approval of this week. */
  /** `unconfirmed`: a send started long ago and its result was never recorded (it may have gone out): check before resending. */
  status: 'none' | 'sending' | 'sent' | 'failed' | 'unconfirmed'
  /** When it was sent, on the company's clock ("8:31 AM" today, else "Fri, Dec 19 at 8:31 AM"). */
  atWords: string | null
}

/** Payroll admins and owners only (checked here too); read-only. A week that is not approved has nothing to show. */
export async function loadAccountingState(admin: SupabaseClient, orgId: string, periodId: string, actorUserId: string, now: Date = new Date()): Promise<AccountingState | null> {
  if (!(await canHandleAccountingPay(admin, await loadActor(admin, orgId, actorUserId)))) return null
  const [{ data: period }, saved, { data: org }] = await Promise.all([
    orgDb(admin, orgId).from('payroll_periods').select('id, status, locked_at').eq('id', periodId).maybeSingle(),
    loadSavedRecipients(admin, orgId),
    admin.from('orgs').select('timezone').eq('id', orgId).maybeSingle(),
  ])
  if (!period || (period.status !== 'locked' && period.status !== 'paid')) return null
  const recipients = await resolveRecipients(admin, orgId, saved)
  const key = accountingSendKey(periodId, period.locked_at as string | null)
  const { data } = await orgDb(admin, orgId).from(LEDGER).select('id, blast_type, send_date, recipients_sent, claimed_at, sent_at').eq('blast_type', key).limit(1)
  const row = ((data ?? []) as LedgerRow[])[0] ?? null
  const tz = orgTimeZone((org as { timezone?: unknown } | null)?.timezone)
  let status: AccountingState['status'] = 'none'
  let atWords: string | null = null
  if (row?.sent_at) {
    status = 'sent'
    atWords = ymdInZone(new Date(row.sent_at), tz) === ymdInZone(now, tz) ? formatTimeInTimezone(row.sent_at, tz) : formatDateTimeInTimezone(row.sent_at, tz)
  } else if (row) {
    status = Number(row.recipients_sent) === FAILED ? 'failed' : now.getTime() - new Date(row.claimed_at).getTime() > STALE_CLAIM_MS ? 'unconfirmed' : 'sending'
  }
  return { configured: recipients.length > 0, toWords: recipientWords(recipients.map((r) => r.label)), status, atWords }
}
