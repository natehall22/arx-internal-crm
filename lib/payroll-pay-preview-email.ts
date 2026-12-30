/**
 * Pay preview email (Nathan, 2026-12-22): before a week is approved, each person with pay lines gets ONE email with only their own
 * pay (lib/payroll-pay-preview.ts builds the words) and their own landscape pay sheet (the existing `renderPaySheets`, which draws an
 * open week as a PREVIEW). Crew members who never sign in get it at the email on their profile.
 *
 * ONE function sends it (`sendPayPreviews`): the "Send pay previews" button on Pay this week, the owner's automatic weekly run
 * (`runAutoPayPreviews`, cron /api/cron/pay-previews) and, later, the AI connector call the same function. Payroll admins and owners
 * only (the accounting email's gate `canHandleAccountingPay`, from the database; PAYROLL_ADMIN_ROLES unchanged).
 *
 * Idempotent per person per version: the email ledger `email_blast_sends` (unique per company + key + week ending), key
 * `pay_preview:<period>:<user>:<version>`; the version changes when that person's pay lines / hours / total change
 * (`payPreviewVersion`). A double tap, two tabs or a retry send once; a later change sends an "Updated pay preview". The ledger
 * helpers are the accounting email's own (claim, take-over of a failed / abandoned claim, finish, audit row in the same ledger).
 *
 * Previews only before approval: an approved week answers 409 (the approved flow — statements and the accounting email — applies).
 * From = getCrmEmailFrom(orgId) ('' = the company's email is not set up = nothing sent, never another company's From). Body signed
 * with the company's own name. Reply-To = the company's payroll contact: the "Approved pay email" people, else the company email.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { validEmailOrNull } from '@/lib/company-mail'
import { crmLoginState } from '@/lib/crm-login'
import { getOrgBrand } from '@/lib/org-brand'
import { loadOrgFeatures } from '@/lib/org-features'
import { mergeOrgSettings } from '@/lib/org-settings'
import {
  canHandleAccountingPay,
  claimSend,
  finishClaim,
  ledgerAudit,
  LEDGER_FAILED,
  loadActor,
  loadSavedRecipients,
  resolveRecipients,
  STALE_CLAIM_MS,
} from '@/lib/payroll-accounting-email'
import { findCurrentPayWeekPeriod, loadPayWeek, type PayWeek, type PayWeekPerson } from '@/lib/payroll-pay-week'
import {
  autoPreviewDue,
  PAY_PREVIEW_SETTINGS_KEY,
  payPreviewBody,
  payPreviewKey,
  payPreviewKeyPrefix,
  payPreviewSubject,
  payPreviewVersion,
  previewPeople,
  readPayPreviewSchedule,
  type PayPreviewSchedule,
  type PayPreviewState,
  type PreviewSend,
} from '@/lib/payroll-pay-preview'
import { mapLimit } from '@/lib/map-limit'
import { weekdayOfYmd } from '@/lib/service-plans'
import { getCrmEmailFrom, getMailTransport } from '@/lib/setter-email'
import { isSuperAdmin } from '@/lib/super-admin'
import { orgDb } from '@/lib/supabase/org-db'
import type { PaidDay } from '@/lib/time-tracking'
import { formatDateTimeInTimezone, formatTimeInTimezone, hourInZone, orgTimeZone, ymdInZone } from '@/lib/timezone'

const LEDGER = 'email_blast_sends'
/** People emailed side by side (each send renders one PDF and talks to the mail server). */
const SEND_CONCURRENCY = 3

export type PreviewPersonResult = {
  userId: string
  name: string
  /** `approved`: the week was approved while the previews were going out; that person was not emailed. */
  status: 'sent' | 'updated' | 'already_sent' | 'sending' | 'no_email' | 'approved' | 'failed'
}

export type PayPreviewSendResult =
  | { ok: true; sent: number; skipped: number; failed: number; people: PreviewPersonResult[] }
  | { ok: false; status: number; error: string; code?: string }

type UserRow = { id: string; full_name: string | null; email: string | null; active: boolean | null }

/** Clocked time by day per person for this week (company zone). Empty when the clock is off or unreadable: the preview still goes. */
async function loadDays(admin: SupabaseClient, orgId: string, week: PayWeek, now: Date): Promise<Map<string, PaidDay[]>> {
  const out = new Map<string, PaidDay[]>()
  try {
    if (!(await loadOrgFeatures(admin, orgId)).timeTracking) return out
    const { loadTimeWeek } = await import('@/lib/time-tracking-db')
    const tw = await loadTimeWeek(admin, orgId, new Date(week.period.cutoffAt), now)
    if (!tw.ready || tw.cutoffAt !== new Date(week.period.cutoffAt).toISOString()) return out
    for (const p of tw.people) out.set(p.userId, p.byDay)
  } catch (e) {
    console.error('pay preview: hours by day not loaded', (e as Error)?.message || e)
  }
  return out
}

/** Where "Reply to this email" goes: the Approved pay email people, else the company email. Never another company's. */
async function replyToFor(admin: SupabaseClient, orgId: string, companyEmail: string): Promise<string[]> {
  const acct = await resolveRecipients(admin, orgId, await loadSavedRecipients(admin, orgId)).catch(() => [])
  if (acct.length) return acct.map((r) => r.email)
  const own = validEmailOrNull(companyEmail)
  return own ? [own.toLowerCase()] : []
}

/**
 * THE send. `userIds` = only these people (a single "Send" on one row); left out = everyone with pay lines. `trigger`: 'manual'
 * (the button) or 'auto' (the owner's weekly run). Never throws for one person's mail problem: that person reads 'failed'.
 */
export async function sendPayPreviews(
  admin: SupabaseClient,
  input: { orgId: string; periodId: string; actorUserId: string; trigger: 'manual' | 'auto'; userIds?: string[]; now?: Date }
): Promise<PayPreviewSendResult> {
  const { orgId, periodId } = input
  const now = input.now ?? new Date()
  const actor = await loadActor(admin, orgId, input.actorUserId)
  if (!(await canHandleAccountingPay(admin, actor))) return { ok: false, status: 403, error: 'Only payroll admins can send pay previews.', code: 'forbidden' }

  const { data: period } = await orgDb(admin, orgId).from('payroll_periods').select('id, status').eq('id', periodId).maybeSingle()
  if (!period) return { ok: false, status: 404, error: 'Week not found' }
  if (period.status !== 'open') return { ok: false, status: 409, error: 'This week is approved. Previews are only sent before approval.', code: 'approved' }
  if (!process.env.SMTP_HOST) return { ok: false, status: 503, error: 'Email is not set up on this server (SMTP). Nothing was sent.', code: 'no_smtp' }
  const from = await getCrmEmailFrom(orgId, admin)
  if (!from) return { ok: false, status: 409, error: "The company's email is not set up. Nothing was sent.", code: 'no_from' }

  const week = await loadPayWeek(admin, orgId, now, periodId)
  if (week.state !== 'draft') return { ok: false, status: 409, error: 'This week is approved. Previews are only sent before approval.', code: 'approved' }
  const wanted = input.userIds ? new Set(input.userIds) : null
  const people = previewPeople(week.people).filter((p) => !wanted || wanted.has(p.userId))
  if (people.length === 0) return { ok: true, sent: 0, skipped: 0, failed: 0, people: [] }

  const db = orgDb(admin, orgId)
  const [{ data: userRows }, { data: earlierRows }, brand, days] = await Promise.all([
    db.from('users').select('id, full_name, email, active').in('id', people.map((p) => p.userId)),
    db.from(LEDGER).select('blast_type, sent_at').like('blast_type', `${payPreviewKeyPrefix(periodId)}%`).not('sent_at', 'is', null),
    getOrgBrand(admin, orgId),
    loadDays(admin, orgId, week, now),
  ])
  const users = new Map(((userRows ?? []) as UserRow[]).map((u) => [u.id, u]))
  const sentKeys = ((earlierRows ?? []) as Array<{ blast_type: string }>).map((r) => r.blast_type)
  const replyTo = await replyToFor(admin, orgId, brand.email)

  // Only people who will really be emailed get a PDF; loaded lazily so nothing heavy runs for a week with no one to email.
  // Someone who left but still has pay lines on this OPEN week (their last check) still gets their preview.
  const sendable = people.filter((p) => {
    const u = users.get(p.userId)
    return u && validEmailOrNull(u.email)
  })
  let sheets = new Map<string, { filename: string; pdf: Buffer; taxLine?: string }>()
  if (sendable.length) {
    try {
      const { renderPaySheets } = await import('@/lib/payroll-pay-sheet-server')
      const only: PayWeek = { ...week, people: sendable }
      sheets = new Map((await renderPaySheets(admin, orgId, only, { now, employeeCopy: true })).filter((s) => s.userId).map((s) => [s.userId as string, s]))
    } catch (e) {
      console.error('pay preview: pay sheets not rendered (sending without them)', (e as Error)?.message || e)
    }
  }

  const sendOne = async (p: PayWeekPerson): Promise<PreviewPersonResult> => {
    const u = users.get(p.userId)
    const base = { userId: p.userId, name: p.name }
    const to = validEmailOrNull(u?.email)?.toLowerCase()
    if (!to) return { ...base, status: 'no_email' }
    const version = payPreviewVersion(p)
    const key = payPreviewKey(periodId, p.userId, version)
    let claim
    try {
      claim = await claimSend(admin, orgId, key, week.period.weekEnding, now)
    } catch (e) {
      console.error('pay preview: ledger claim failed', p.userId, (e as Error)?.message || e)
      return { ...base, status: 'failed' }
    }
    if (claim.kind === 'sent') return { ...base, status: 'already_sent' }
    if (claim.kind === 'sending') return { ...base, status: 'sending' }
    // Claim, then check: the week may have been approved while earlier people were being emailed. Release the claim and skip.
    const { data: still } = await orgDb(admin, orgId).from('payroll_periods').select('status').eq('id', periodId).maybeSingle()
    if ((still as { status?: string } | null)?.status !== 'open') {
      await finishClaim(admin, orgId, claim.rowId, 'failed', new Date())
      return { ...base, status: 'approved' }
    }
    const updated = sentKeys.some((k) => k.startsWith(`${payPreviewKeyPrefix(periodId)}${p.userId}:`) && k !== key)
    const sheet = sheets.get(p.userId)
    const at = new Date()
    try {
      await getMailTransport(orgId).sendMail({
        from,
        to,
        ...(replyTo.length ? { replyTo } : {}),
        subject: payPreviewSubject({ weekStart: week.period.weekStart, weekEnding: week.period.weekEnding, updated, companyName: brand.name }),
        text: payPreviewBody({
          person: p,
          weekStart: week.period.weekStart,
          weekEnding: week.period.weekEnding,
          payDate: week.period.payDate,
          days: days.get(p.userId) ?? [],
          updated,
          sheetAttached: !!sheet,
          companyName: brand.name,
          canReply: replyTo.length > 0,
          taxLine: sheet?.taxLine,
        }),
        attachments: sheet ? [{ filename: sheet.filename.replace(/\.pdf$/i, '_Preview.pdf'), content: sheet.pdf, contentType: 'application/pdf' }] : [],
      })
    } catch (e) {
      console.error('pay preview email failed', p.userId, (e as Error)?.message || e)
      await finishClaim(admin, orgId, claim.rowId, 'failed', new Date())
      await ledgerAudit(admin, orgId, 'pay_preview_audit', { periodId, actorUserId: actor!.id, trigger: input.trigger, result: `failed-${p.userId}`, addresses: [to], sendDate: week.period.weekEnding, at })
      return { ...base, status: 'failed' }
    }
    // The mail went out. Nothing after this line may mark it failed (a retry would email twice).
    const recorded = await finishClaim(admin, orgId, claim.rowId, { sent: 1 }, new Date())
    await ledgerAudit(admin, orgId, 'pay_preview_audit', { periodId, actorUserId: actor!.id, trigger: input.trigger, result: `${recorded ? (updated ? 'sent_updated' : 'sent') : 'sent_unrecorded'}-${p.userId}`, addresses: [to], sendDate: week.period.weekEnding, at })
    return { ...base, status: updated ? 'updated' : 'sent' }
  }

  const results = await mapLimit(people, SEND_CONCURRENCY, (p) => sendOne(p).catch((e): PreviewPersonResult => {
    console.error('pay preview: person failed', p.userId, (e as Error)?.message || e)
    return { userId: p.userId, name: p.name, status: 'failed' }
  }))
  return {
    ok: true,
    sent: results.filter((r) => r.status === 'sent' || r.status === 'updated').length,
    skipped: results.filter((r) => r.status === 'no_email' || r.status === 'approved' || r.status === 'already_sent' || r.status === 'sending').length,
    failed: results.filter((r) => r.status === 'failed').length,
    people: results,
  }
}

// ── Screen state ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What Pay this week shows per person: their preview sends this week (newest first, by version) and who has no email / is switched
 * off. The screen compares each person's CURRENT version (payPreviewVersion over the week it already has) to say "Preview sent 8:31
 * AM" or "Changed since preview" — no second pay calculation here. Payroll admins and owners only. Ids only (no addresses).
 */
export async function loadPayPreviewState(admin: SupabaseClient, orgId: string, periodId: string, actorUserId: string, now: Date = new Date()): Promise<PayPreviewState | null> {
  const actor = await loadActor(admin, orgId, actorUserId)
  if (!(await canHandleAccountingPay(admin, actor))) return null
  const db = orgDb(admin, orgId)
  const [{ data: rows }, { data: users }, { data: org }] = await Promise.all([
    db.from(LEDGER).select('blast_type, recipients_sent, claimed_at, sent_at').like('blast_type', `${payPreviewKeyPrefix(periodId)}%`).order('claimed_at', { ascending: false }).limit(2000),
    db.from('users').select('id, email').limit(5000),
    admin.from('orgs').select('timezone, settings').eq('id', orgId).maybeSingle(),
  ])
  const tz = orgTimeZone((org as { timezone?: unknown } | null)?.timezone)
  const sends: Record<string, PreviewSend[]> = {}
  for (const r of (rows ?? []) as Array<{ blast_type: string; recipients_sent: number | null; claimed_at: string; sent_at: string | null }>) {
    const [, , userId, version] = r.blast_type.split(':')
    if (!userId || !version) continue
    const status: PreviewSend['status'] = r.sent_at ? 'sent' : Number(r.recipients_sent) === LEDGER_FAILED || now.getTime() - new Date(r.claimed_at).getTime() > STALE_CLAIM_MS ? 'failed' : 'sending'
    const when = r.sent_at ?? null
    const atWords = when ? (ymdInZone(new Date(when), tz) === ymdInZone(now, tz) ? formatTimeInTimezone(when, tz) : formatDateTimeInTimezone(when, tz)) : null
    ;(sends[userId] ??= []).push({ version, status, atWords })
  }
  const noEmail: string[] = []
  for (const u of (users ?? []) as Array<{ id: string; email: string | null }>) if (!validEmailOrNull(u.email)) noEmail.push(u.id)
  return { sends, noEmail, schedule: readPayPreviewSchedule((org as { settings?: unknown } | null)?.settings), canEditSchedule: isSuperAdmin(actor) }
}

/**
 * "Add email" on a No email row (payroll admins and owners): fills `users.email` ONLY for a person who has none, so their next preview
 * can go out. Never changes an existing email (that is the Users screen's admin-only edit, which also moves the sign-in); a person who
 * signs in keeps their sign-in email, a no-login person's auth account gets the same email. An address already used by another person is refused. Audited in the email ledger.
 */
export async function addPayEmail(admin: SupabaseClient, input: { orgId: string; actorUserId: string; userId: string; email: unknown }): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const actor = await loadActor(admin, input.orgId, input.actorUserId)
  if (!(await canHandleAccountingPay(admin, actor))) return { ok: false, status: 403, error: 'Only payroll admins can add a pay email.' }
  const raw = typeof input.email === 'string' ? input.email.trim() : ''
  const email = validEmailOrNull(raw)
  if (!email || email !== raw) return { ok: false, status: 400, error: 'Enter a valid email address.' }
  const { data: target } = await orgDb(admin, input.orgId).from('users').select('id, email').eq('id', input.userId).maybeSingle()
  if (!target) return { ok: false, status: 404, error: 'Person not found' }
  if (validEmailOrNull((target as { email?: string | null }).email)) return { ok: false, status: 409, error: 'They already have an email. Change it on the Users screen.' }
  // org-scope-ok: emails are unique across every company (one sign-in table), so the duplicate check is global on purpose
  const { data: taken } = await admin.from('users').select('id').ilike('email', email.replace(/[\\%_]/g, (c) => `\\${c}`)).neq('id', input.userId).limit(1)
  if ((taken ?? []).length) return { ok: false, status: 409, error: 'That email is already used by someone else.' }
  // A person with no CRM login: their auth account gets the same email first (no confirmation mail: email_confirm), so a later
  // "Turn on login" set-password link reaches it. A person who signs in keeps their sign-in email untouched.
  if ((await crmLoginState(admin, input.orgId, input.userId)) === 'off') {
    const { error: authErr } = await admin.auth.admin.updateUserById(input.userId, { email: email.toLowerCase(), email_confirm: true })
    if (authErr) return { ok: false, status: 409, error: 'That email could not be saved (it may already be used).' }
  }
  // Conditional on the value read (blank or not an email), so a change made meanwhile on the Users screen is never overwritten.
  const cur = (target as { email?: string | null }).email ?? null
  const upd = orgDb(admin, input.orgId).from('users').update({ email: email.toLowerCase() }).eq('id', input.userId)
  const { data: updated, error } = await (cur === null ? upd.is('email', null) : upd.eq('email', cur)).select('id')
  if (error) return { ok: false, status: 500, error: 'Could not save' }
  if (!(updated ?? []).length) return { ok: false, status: 409, error: 'Their email changed just now. Reload and try again.' }
  const at = new Date()
  const { data: org } = await admin.from('orgs').select('timezone').eq('id', input.orgId).maybeSingle()
  await ledgerAudit(admin, input.orgId, 'pay_preview_audit', { actorUserId: actor!.id, trigger: 'settings', result: `email_added-${input.userId}`, addresses: [email.toLowerCase()], sendDate: ymdInZone(at, orgTimeZone((org as { timezone?: unknown } | null)?.timezone)), at })
  return { ok: true }
}

// ── Owner setting + the automatic weekly run ────────────────────────────────────────────────────────────────────────────────

export type SaveScheduleResult = { ok: true; schedule: PayPreviewSchedule } | { ok: false; status: number; error: string }

/** "Send pay previews automatically on <weekday> <hour>" — owners only (written only here, at path ['payPreview']). Audited. */
export async function savePayPreviewSchedule(admin: SupabaseClient, input: { orgId: string; actorUserId: string; auto: unknown; weekday: unknown; hour: unknown }): Promise<SaveScheduleResult> {
  const actor = await loadActor(admin, input.orgId, input.actorUserId)
  if (!isSuperAdmin(actor) || !(await canHandleAccountingPay(admin, actor))) return { ok: false, status: 403, error: 'Only an owner can change automatic pay previews.' }
  const int = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max
  if (typeof input.auto !== 'boolean' || !int(input.weekday, 0, 6) || !int(input.hour, 0, 23)) return { ok: false, status: 400, error: 'Pick a day and a time.' }
  const schedule: PayPreviewSchedule = { auto: input.auto, weekday: input.weekday as number, hour: input.hour as number, savedBy: input.auto ? actor!.id : null }
  const { error } = await mergeOrgSettings(admin, input.orgId, schedule, { path: [PAY_PREVIEW_SETTINGS_KEY] })
  if (error) {
    console.error('pay preview schedule save', error)
    return { ok: false, status: 500, error: 'Could not save' }
  }
  const at = new Date()
  const { data: org } = await admin.from('orgs').select('timezone').eq('id', input.orgId).maybeSingle()
  await ledgerAudit(admin, input.orgId, 'pay_preview_schedule', { actorUserId: actor!.id, trigger: 'settings', result: schedule.auto ? `on-${schedule.weekday}-${schedule.hour}` : 'off', addresses: [], sendDate: ymdInZone(at, orgTimeZone((org as { timezone?: unknown } | null)?.timezone)), at })
  return { ok: true, schedule }
}

export type AutoRunResult = { status: 'off' | 'not_due' | 'no_week' | 'already_ran' | 'owner_gone' | 'skipped_approved' | 'ran'; sent?: number; failed?: number }

/**
 * The hourly run for one company: on the owner's chosen local weekday, at or after the chosen hour, send previews for the current
 * week (the one that just ended; never created here), only while it is still open — an approved week is recorded as skipped. Once per week (ledger key `pay_preview_auto:<period>`), under the owner who turned
 * it on — if they are no longer an owner / payroll admin, nothing is sent. Then it is the same `sendPayPreviews`.
 */
export async function runAutoPayPreviews(admin: SupabaseClient, org: { id: string; settings: unknown; timezone: string }, now: Date = new Date()): Promise<AutoRunResult> {
  const schedule = readPayPreviewSchedule(org.settings)
  if (!schedule.auto || !schedule.savedBy) return { status: 'off' }
  const local = { weekday: weekdayOfYmd(ymdInZone(now, org.timezone)), hour: hourInZone(now, org.timezone) }
  if (!autoPreviewDue(schedule, local)) return { status: 'not_due' }
  const owner = await loadActor(admin, org.id, schedule.savedBy)
  if (!isSuperAdmin(owner) || !(await canHandleAccountingPay(admin, owner))) return { status: 'owner_gone' }
  // The CURRENT week (the one that just ended), never created here. Already approved: recorded as skipped so it shows in the ledger.
  const period = await findCurrentPayWeekPeriod(admin, org.id, now)
  if (!period) return { status: 'no_week' }
  const claim = await claimSend(admin, org.id, `pay_preview_auto:${period.id}`, period.weekEnding, now)
  if (claim.kind !== 'claimed') return { status: 'already_ran' }
  if (period.status !== 'open') {
    await finishClaim(admin, org.id, claim.rowId, { sent: 0 }, new Date())
    await ledgerAudit(admin, org.id, 'pay_preview_audit', { periodId: period.id, actorUserId: owner!.id, trigger: 'auto', result: 'skipped_approved', addresses: [], sendDate: period.weekEnding, at: now })
    return { status: 'skipped_approved' }
  }
  const res = await sendPayPreviews(admin, { orgId: org.id, periodId: period.id, actorUserId: owner!.id, trigger: 'auto', now })
  // The weekly run is done either way (people who failed are shown on Pay this week with a Send button); a refusal is recorded failed.
  await finishClaim(admin, org.id, claim.rowId, res.ok ? { sent: res.sent } : 'failed', new Date())
  return { status: 'ran', sent: res.ok ? res.sent : 0, failed: res.ok ? res.failed : 1 }
}
