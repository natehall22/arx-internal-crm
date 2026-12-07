/**
 * Resend's bounce / complaint webhook (server only) → the ONE opt-out writer, `suppressAddress`. Over SMTP a bad address
 * showed up as a 5xx at send time; through Resend the send call always "accepts" and a hard bounce arrives later here.
 *
 * - Signature: Svix (`svix-id`, `svix-timestamp`, `svix-signature`), HMAC-SHA256 over `<id>.<timestamp>.<raw body>` with the
 *   base64 secret after `whsec_` in RESEND_WEBHOOK_SECRET, timestamp within 5 minutes. No secret = refused.
 * - Handled: `email.bounced` with bounce.type 'Permanent' → 'bounced'; `email.complained` → 'complained'. Everything else is
 *   acknowledged and ignored (a temporary bounce may pass later).
 * - Which company: by the From the event carries — at a company's own verified domain (`settings.mail.from_domain`) that
 *   company; at the shared product domain (`COMPANY_MAIL_FROM_DOMAIN`) the one company whose no-reply From matches exactly;
 *   two companies with the same name are narrowed to the one that sent an automatic email to that address. No single
 *   company = ignored and logged (never guessed). One recipient only (every automatic customer email has one).
 * - Idempotent: `suppressAddress` keeps the first row per company + address (a replay or a second event is a no-op).
 */
import { createHmac, timingSafeEqual } from 'node:crypto'

import type { SupabaseClient } from '@supabase/supabase-js'

import { companyFromHeader, parseAddresses } from '@/lib/company-mail'
import { normalizeEmail } from '@/lib/customer-message-channels'
import { suppressAddress, type SuppressionReason } from '@/lib/customer-message-suppressions'
import { orgDb } from '@/lib/supabase/org-db'

const TOLERANCE_S = 5 * 60
const RECENT_DAYS = 30
const ORGS_PAGE = 1000

export function resendWebhookSecret(): string | null {
  const s = process.env.RESEND_WEBHOOK_SECRET?.trim() ?? ''
  return s ? s : null
}

/** Svix signature check. Pure (now in ms). */
export function verifySvixSignature(secret: string, raw: string, headers: Headers, nowMs: number): boolean {
  const id = headers.get('svix-id') ?? ''
  const ts = headers.get('svix-timestamp') ?? ''
  const sigs = headers.get('svix-signature') ?? ''
  if (!id || !/^\d{1,12}$/.test(ts) || !sigs) return false
  if (Math.abs(nowMs / 1000 - Number(ts)) > TOLERANCE_S) return false
  let key: Buffer
  try {
    key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64')
  } catch {
    return false
  }
  if (key.length === 0) return false
  const expected = createHmac('sha256', key).update(`${id}.${ts}.${raw}`).digest()
  for (const part of sigs.split(' ')) {
    const [version, sig] = part.split(',', 2)
    if (version !== 'v1' || !sig) continue
    const got = Buffer.from(sig, 'base64')
    if (got.length === expected.length && timingSafeEqual(got, expected)) return true
  }
  return false
}

export type ResendEvent = { type: string; from: string; to: string[]; bounceType: string | null; emailId: string | null }

export function parseResendEvent(raw: string): ResendEvent | null {
  let j: unknown
  try {
    j = JSON.parse(raw)
  } catch {
    return null
  }
  if (!j || typeof j !== 'object') return null
  const e = j as { type?: unknown; data?: { from?: unknown; to?: unknown; email_id?: unknown; bounce?: { type?: unknown } } }
  if (typeof e.type !== 'string') return null
  const d = e.data ?? {}
  const to = Array.isArray(d.to) ? d.to.filter((x): x is string => typeof x === 'string') : typeof d.to === 'string' ? [d.to] : []
  return {
    type: e.type,
    from: typeof d.from === 'string' ? d.from : '',
    to,
    bounceType: typeof d.bounce?.type === 'string' ? d.bounce.type : null,
    emailId: typeof d.email_id === 'string' ? d.email_id : null,
  }
}

/** The reason to record, or null when this event must not suppress anything. Pure. */
export function suppressionReasonFor(e: ResendEvent): SuppressionReason | null {
  if (e.type === 'email.complained') return 'complained'
  if (e.type === 'email.bounced' && (e.bounceType ?? '').toLowerCase() === 'permanent') return 'bounced'
  return null
}

const sharedDomain = () => String(process.env.COMPANY_MAIL_FROM_DOMAIN ?? '').trim().toLowerCase().replace(/^@/, '')

/** Which company sent this email (see the file comment); null when not exactly one. */
export async function companyForEvent(admin: SupabaseClient, e: ResendEvent, recipient: string): Promise<string | null> {
  const from = parseAddresses(e.from)
  if (from.length !== 1) return null
  const address = from[0].address.toLowerCase()
  const domain = address.slice(address.lastIndexOf('@') + 1)
  const shared = sharedDomain()
  if (shared && domain === shared) {
    if (address !== `no-reply@${shared}`) return null
    // Every company's no-reply From, built the way the sender builds it (companyFromHeader), compared in JS: a name the From
    // cleaner changes (quotes, angle brackets, extra spaces) still matches.
    const want = companyFromHeader(from[0].name, shared)
    const ids: string[] = []
    for (let offset = 0; ; offset += ORGS_PAGE) {
      // org-scope-ok: orgs is the company list itself (no org_id); matched by the exact From this app wrote for the company.
      const { data, error } = await admin.from('orgs').select('id, name').order('id').range(offset, offset + ORGS_PAGE - 1)
      if (error) throw new Error(`resend webhook: company lookup failed (${error.message})`)
      const rows = (data ?? []) as Array<{ id: string; name: unknown }>
      for (const o of rows) if (companyFromHeader(o.name, shared) === want) ids.push(o.id)
      if (rows.length < ORGS_PAGE) break
    }
    return narrow(admin, ids, recipient)
  }
  // org-scope-ok: orgs is the company list itself (no org_id); a company's own domain is set only by SQL (guarded).
  const { data, error } = await admin.from('orgs').select('id').eq('settings->mail->>from_domain', domain).limit(20)
  if (error) throw new Error(`resend webhook: company lookup failed (${error.message})`)
  return narrow(admin, ((data ?? []) as Array<{ id: string }>).map((o) => o.id), recipient)
}

async function narrow(admin: SupabaseClient, ids: string[], recipient: string): Promise<string | null> {
  if (ids.length <= 1) return ids[0] ?? null
  const since = new Date(Date.now() - RECENT_DAYS * 86_400_000).toISOString()
  const sent: string[] = []
  for (const id of ids) {
    const { data, error } = await orgDb(admin, id).from('customer_messages').select('id').eq('channel', 'email').eq('to_address', recipient).gte('created_at', since).limit(1)
    if (error) throw new Error(`resend webhook: message lookup failed (${error.message})`)
    if ((data ?? []).length > 0) sent.push(id)
  }
  return sent.length === 1 ? sent[0] : null
}

export type ResendWebhookResult = { status: 200 | 500; handled: string }

/** Handle one verified event. 500 only when Resend should retry (a database error). */
export async function processResendEvent(admin: SupabaseClient, e: ResendEvent): Promise<ResendWebhookResult> {
  const reason = suppressionReasonFor(e)
  if (!reason) return { status: 200, handled: 'ignored' }
  const recipients = e.to.map((t) => normalizeEmail(parseAddresses(t)[0]?.address ?? t)).filter((x): x is string => !!x)
  if (recipients.length !== 1) {
    console.warn('[resend webhook] not exactly one recipient; nothing suppressed', { type: e.type, emailId: e.emailId, count: recipients.length })
    return { status: 200, handled: 'ambiguous_recipient' }
  }
  try {
    const orgId = await companyForEvent(admin, e, recipients[0])
    if (!orgId) {
      console.warn('[resend webhook] no single company for this sender; nothing suppressed', { type: e.type, emailId: e.emailId })
      return { status: 200, handled: 'unknown_company' }
    }
    await suppressAddress(admin, orgId, 'email', recipients[0], reason, { detail: `Resend ${e.type}${e.emailId ? ` ${e.emailId}` : ''}` })
    return { status: 200, handled: reason }
  } catch (err) {
    console.error('[resend webhook] failed; Resend will retry', err instanceof Error ? err.message : err)
    return { status: 500, handled: 'error' }
  }
}
