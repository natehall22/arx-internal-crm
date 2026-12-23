/**
 * Signing IN PERSON on a staff member's phone (server only) — the ONE shared path. Pure rules: lib/signing/in-person-rules.ts.
 *
 *   inPersonConsentFor  the e-sign notice + whether the company wants a code (GET /api/signing/consent?inPerson=1 and the door
 *                       soft wash page both read this)
 *   sendInPersonCode    6-digit code to the CUSTOMER's own email (and a text only when the company's `texting` feature is on and
 *                       the number may be texted; never a new paid channel), hashed, 10-minute expiry, rate-limited
 *   checkInPerson       THE gate before a signature taken in person counts: staff contact refused (office bell), e-sign consent (always, in person), the code when the company requires it, the photo stored.
 *                       Returns the evidence the caller stores with the signature and passes to completion.
 *   completeInPersonQuote  certificate + signing_events for a door-sold quote (a quote has no contract row; completeEnvelope
 *                       covers contracts / change orders with the same `inPerson` evidence).
 *
 * HOW A DOCUMENT USES IT (soft wash today, Forms next): (1) the rep's screen calls `sendInPersonCode` when `codeRequired`;
 * (2) the sign route calls `checkInPerson(admin, { orgId, actor, input: readInPersonInput(body), subject, ... })` BEFORE its own
 * signing function, refusing on `ok: false`; (3) it signs through its NORMAL function (soft wash: approveQuote; Forms: the
 * signature-request sign) with `evidence` stored on the record; (4) it completes: `completeEnvelope(..., { inPerson: evidence })`
 * for engine documents, `completeInPersonQuote` for a quote. Migration 202612210040 (NOT applied) adds the code table and the
 * 'quote' / 'code_*' values; until then events for a quote are skipped and a company that requires a code cannot sign in person.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'

import { renderCustomerEmail } from '@/lib/customer-email-layout'
import { getDocumentBrand } from '@/lib/org-brand'
import { loadOrgFeatures } from '@/lib/org-features'
import { buildCertificatePdf } from '@/lib/signing/certificate'
import { emailCompanyFromBrand, fileSignedCopies, type FiledAs } from '@/lib/signing/complete'
import { consentCheck, esignDisclosure, type ConsentDisclosure } from '@/lib/signing/consent'
import { listSigningEvents, recordSigningEvent } from '@/lib/signing/events'
import { sha256Hex } from '@/lib/signing/hash'
import {
  IN_PERSON_CODE_MAX_TRIES,
  IN_PERSON_CODE_SENDS_PER_REP_HOUR,
  IN_PERSON_CODE_SENDS_PER_SUBJECT,
  IN_PERSON_CODE_TTL_MS,
  maskEmail,
  newSigningCode,
  staffContactMatch,
  OWN_PHONE_AUDIT,
  OWN_PHONE_REMEMBERED_DAYS,
  type InPersonEvidence,
  type InPersonInput,
  type StaffContact,
} from '@/lib/signing/in-person-rules'
import { sendSigningEmail } from '@/lib/signing/mail'
import { loadSigningSettings } from '@/lib/signing/settings-server'
import type { EnvelopeRow, SigningEventRow } from '@/lib/signing/types'
import { isMissingTable } from '@/lib/supabase/errors'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import { orgDb } from '@/lib/supabase/org-db'

export type InPersonSubject = { kind: 'quote' | 'signature-request' | 'contract' | 'change-order'; id: string }
export type InPersonRefusal = { ok: false; status: 400 | 403 | 409 | 429 | 503; error: string; code?: string }

const CODES = 'signing_codes'

/** What the rep's phone shows before the customer signs: the e-sign notice (always shown in person) and whether a code is needed. */
export async function inPersonConsentFor(admin: SupabaseClient, orgId: string): Promise<{ disclosure: ConsentDisclosure; codeRequired: boolean }> {
  const [settings, brand] = await Promise.all([loadSigningSettings(admin, orgId), getDocumentBrand(admin, orgId)])
  return { disclosure: esignDisclosure({ name: brand.name, phone: brand.phone, email: brand.email }), codeRequired: settings.inPersonCode }
}

/** Every staff email and phone of the company (active or not: a deactivated rep's inbox is still not the customer's). Null = could not read. */
async function loadStaffContacts(admin: SupabaseClient, orgId: string): Promise<StaffContact[] | null> {
  const { data, error } = await orgDb(admin, orgId).from('users').select('email, phone')
  if (error) {
    // A missing phone column on an old copy: emails alone still protect the signed copy.
    if (/phone/.test(error.message ?? '')) {
      const again = await orgDb(admin, orgId).from('users').select('email')
      if (again.error) return null
      return ((again.data ?? []) as Array<{ email: string | null }>).map((u) => ({ email: u.email, phone: null }))
    }
    return null
  }
  // Numbers a staff member changed away from recently, so clearing your own number never frees it to pose as a customer's.
  const since = new Date(Date.now() - OWN_PHONE_REMEMBERED_DAYS * 86_400_000).toISOString()
  try {
    // Every page: many changes must not push an old number out of the answer.
    const changes = await fetchSupabaseAllPages<{ before_state: string | null; after_state: string | null }>(
      (from, to) => orgDb(admin, orgId).from('permission_audit').select('before_state, after_state').eq('permission_name', OWN_PHONE_AUDIT).gte('created_at', since).order('id').range(from, to) as never
    )
    const earlier = changes.flatMap((c) => [c.before_state, c.after_state]).filter(Boolean) as string[]
    return [...((data ?? []) as StaffContact[]), ...earlier.map((phone) => ({ email: null, phone }))]
  } catch (e) {
    console.error('[in-person] phone history read failed', e)
    return null
  }
}

/** The office bell (owners + admins + operations of THIS company), with a push. Never throws. */
export async function ringOffice(admin: SupabaseClient, orgId: string, n: { type: string; title: string; body: string; link: string; actorUserId?: string | null; data?: Record<string, unknown> }): Promise<void> {
  try {
    const { data } = await orgDb(admin, orgId).from('users').select('id').in('role', ['owner', 'admin', 'operations']).eq('active', true)
    const to = ((data ?? []) as Array<{ id: string }>).map((u) => u.id).filter((id) => id !== n.actorUserId)
    if (to.length === 0) return
    const { error } = await orgDb(admin, orgId).from('notifications').insert(to.map((id) => ({ recipient_user_id: id, actor_user_id: n.actorUserId ?? null, type: n.type, title: n.title, body: n.body.slice(0, 200), link_url: n.link, data: n.data ?? {} })))
    if (error) console.error('[in-person] office bell failed', error.message)
    const { sendPushToUserBackground } = await import('@/lib/push-apns')
    for (const id of to) sendPushToUserBackground(id, n.title, n.body.slice(0, 120), { type: n.type, url: n.link })
  } catch (e) {
    console.error('[in-person] office bell failed', e)
  }
}

/**
 * The customer's contact must not be a staff member's. Read error = refused (fails closed). A match rings the office (someone
 * tried to send a customer's signed copy, code or cancellation notice to a staff inbox or phone) and is refused.
 */
export async function refuseStaffContact(
  admin: SupabaseClient,
  orgId: string,
  contact: { email: string | null; phone: string | null },
  ring: { actorUserId: string; actorName: string; link: string; what: string }
): Promise<{ ok: true } | InPersonRefusal> {
  const staff = await loadStaffContacts(admin, orgId)
  if (!staff) return { ok: false, status: 503, error: 'Could not check the customer’s contact. Try again.' }
  const hit = staffContactMatch(contact, staff)
  if (!hit) return { ok: true }
  await ringOffice(admin, orgId, {
    type: 'in_person_staff_contact',
    title: 'Customer contact matched a staff member',
    body: `${ring.actorName || 'A rep'} entered a staff ${hit === 'email' ? 'email' : 'phone number'} as the customer’s own on ${ring.what}. It was refused.`,
    link: ring.link,
    actorUserId: ring.actorUserId,
  })
  return { ok: false, status: 409, code: 'staff_contact', error: hit === 'email' ? 'That email belongs to someone at the company. Enter the customer’s own email.' : 'That mobile number belongs to someone at the company. Enter the customer’s own number.' }
}

function codeHash(id: string, code: string): string {
  return createHash('sha256').update(`${id}:${code}`).digest('hex')
}

async function companyCanText(admin: SupabaseClient, orgId: string, phone: string): Promise<{ from: string; to: string } | null> {
  try {
    const f = await loadOrgFeatures(admin, orgId)
    if (!f.texting) return null
    const [{ loadOrgSms }, { normalizeUsPhone }, { checkSmsRecipient }, { smsChannel }] = await Promise.all([import('@/lib/sms/org-sms'), import('@/lib/sms/phone'), import('@/lib/sms/gate'), import('@/lib/customer-message-channels')])
    const row = await loadOrgSms(admin, orgId)
    const to = normalizeUsPhone(phone)
    if (!row?.e164 || row.status !== 'active' || !to || !smsChannel.available()) return null
    const ok = await checkSmsRecipient(admin, orgId, to, new Date())
    return ok.ok ? { from: row.e164, to } : null
  } catch (e) {
    console.error('[in-person] texting check failed; email only', e)
    return null
  }
}

/** Send a fresh code to the customer. Only the hash is stored. Rate-limited per document and per rep (database counts). */
export async function sendInPersonCode(
  admin: SupabaseClient,
  a: { orgId: string; subject: InPersonSubject; email: string; phone: string | null; actorUserId: string; documentTitle: string; now?: Date }
): Promise<{ ok: true; sentTo: string; channels: string[] } | InPersonRefusal> {
  const now = a.now ?? new Date()
  const db = orgDb(admin, a.orgId)
  const tenAgo = new Date(now.getTime() - IN_PERSON_CODE_TTL_MS).toISOString()
  const hourAgo = new Date(now.getTime() - 3_600_000).toISOString()
  const perSubject = await db.from(CODES).select('id', { count: 'exact', head: true }).eq('subject_kind', a.subject.kind).eq('subject_id', a.subject.id).gte('created_at', tenAgo)
  if (perSubject.error) {
    if (isMissingTable(perSubject.error)) return { ok: false, status: 503, code: 'codes_not_ready', error: 'Signing codes aren’t set up yet. Ask the office.' }
    return { ok: false, status: 503, error: 'Could not send a code just now. Try again.' }
  }
  if ((perSubject.count ?? 0) >= IN_PERSON_CODE_SENDS_PER_SUBJECT) return { ok: false, status: 429, error: 'Several codes were just sent. Wait a few minutes, then send a new one.' }
  const perRep = await db.from(CODES).select('id', { count: 'exact', head: true }).eq('created_by', a.actorUserId).gte('created_at', hourAgo)
  if (perRep.error || (perRep.count ?? 0) >= IN_PERSON_CODE_SENDS_PER_REP_HOUR) return { ok: false, status: 429, error: 'Too many codes this hour. Ask the office.' }

  const id = randomUUID()
  const code = newSigningCode((n) => randomBytes(n))
  const brand = await getDocumentBrand(admin, a.orgId)
  const sentTo = maskEmail(a.email)
  const { error } = await db.from(CODES).insert({ id, subject_kind: a.subject.kind, subject_id: a.subject.id, code_hash: codeHash(id, code), channels: ['email'], sent_to: sentTo, attempts: 0, created_at: now.toISOString(), expires_at: new Date(now.getTime() + IN_PERSON_CODE_TTL_MS).toISOString(), created_by: a.actorUserId })
  if (error) return { ok: false, status: 503, error: 'Could not send a code just now. Try again.' }

  const rendered = renderCustomerEmail({
    company: emailCompanyFromBrand(brand),
    heading: `Your signing code: ${code}`,
    paragraphs: [`Type ${code} on the screen in front of you to sign ${a.documentTitle}. The code works for 10 minutes.`, 'If you are not signing anything right now, ignore this email.'],
    unsubscribeUrl: null,
  })
  const channels: string[] = []
  if (await sendSigningEmail({ to: a.email, subject: `${code} is your signing code`, text: rendered.text, html: rendered.html, replyTo: brand.email || null }, a.orgId)) channels.push('email')
  const text = a.phone ? await companyCanText(admin, a.orgId, a.phone) : null
  if (text) {
    const { smsChannel } = await import('@/lib/customer-message-channels')
    const out = await smsChannel.send(text.to, { subject: '', html: '', text: '', sms: `${brand.name}: ${code} is your signing code. It works for 10 minutes.` }, { orgId: a.orgId, from: { name: brand.name, address: brand.email || '' }, replyTo: null, messageId: `signing-code-${id}`, unsubscribeUrl: null, unsubscribePostUrl: null, smsFrom: text.from })
    if (out.ok) {
      channels.push('sms')
      const { logUsage } = await import('@/lib/sms/usage')
      if (out.providerId) await logUsage(admin, a.orgId, { direction: 'out', kind: 'signing_code', segments: out.segments ?? 1, costMicros: out.costMicros ?? null, providerMessageId: out.providerId })
    }
  }
  if (channels.length === 0) return { ok: false, status: 503, code: 'not_delivered', error: 'The code could not be sent. Check the email and try again.' }
  if (a.subject.kind === 'quote') await recordQuoteEvent(admin, a.orgId, a.subject.id, { event: 'code_sent', actor_type: 'staff', actor_user_id: a.actorUserId, meta: { channels, sentTo } })
  return { ok: true, sentTo, channels }
}

/** Check the code the customer typed. Each try is counted with a conditional update; a verified code stays good until it expires. */
export async function verifyInPersonCode(
  admin: SupabaseClient,
  a: { orgId: string; subject: InPersonSubject; code: string | null; now?: Date }
): Promise<{ ok: true; verifiedAt: string; sentTo: string | null } | InPersonRefusal> {
  const now = a.now ?? new Date()
  const db = orgDb(admin, a.orgId)
  const { data, error } = await db.from(CODES).select('id, code_hash, attempts, expires_at, verified_at, sent_to').eq('subject_kind', a.subject.kind).eq('subject_id', a.subject.id).order('created_at', { ascending: false }).limit(1)
  if (error) {
    if (isMissingTable(error)) return { ok: false, status: 503, code: 'codes_not_ready', error: 'Signing codes aren’t set up yet. Ask the office.' }
    return { ok: false, status: 503, error: 'Could not check the code. Try again.' }
  }
  const row = ((data ?? []) as Array<{ id: string; code_hash: string; attempts: number; expires_at: string; verified_at: string | null; sent_to: string | null }>)[0]
  if (!a.code) return { ok: false, status: 400, code: 'code_required', error: 'Type the 6-digit code the customer received.' }
  if (!row) return { ok: false, status: 400, code: 'code_required', error: 'Send the customer a code first.' }
  if (Date.parse(row.expires_at) <= now.getTime()) return { ok: false, status: 400, code: 'code_expired', error: 'That code expired. Send a new one.' }
  const given = Buffer.from(codeHash(row.id, a.code), 'hex')
  const match = given.length === 32 && timingSafeEqual(given, Buffer.from(row.code_hash, 'hex'))
  if (row.verified_at && match) return { ok: true, verifiedAt: row.verified_at, sentTo: row.sent_to }
  if (row.attempts >= IN_PERSON_CODE_MAX_TRIES) return { ok: false, status: 429, code: 'code_locked', error: 'Too many wrong codes. Send a new one.' }
  const { data: counted } = await db.from(CODES).update({ attempts: row.attempts + 1 }).eq('id', row.id).eq('attempts', row.attempts).select('id')
  if ((counted ?? []).length !== 1) return { ok: false, status: 409, error: 'Try the code again.' }
  if (!match) {
    const left = IN_PERSON_CODE_MAX_TRIES - row.attempts - 1
    return { ok: false, status: 400, code: 'code_wrong', error: left > 0 ? `That code isn’t right. ${left} ${left === 1 ? 'try' : 'tries'} left.` : 'Too many wrong codes. Send a new one.' }
  }
  const verifiedAt = now.toISOString()
  await db.from(CODES).update({ verified_at: verifiedAt }).eq('id', row.id).is('verified_at', null)
  if (a.subject.kind === 'quote') await recordQuoteEvent(admin, a.orgId, a.subject.id, { event: 'code_verified', signer_key: 'customer', actor_type: 'signer', meta: { sentTo: row.sent_to } })
  return { ok: true, verifiedAt, sentTo: row.sent_to }
}

/**
 * The optional photo, in the private files bucket beside the signed documents (`org/<org>/signing/<kind>/…`). Named by the
 * document, the rep and the picture's own SHA-256, so a retry with the same photo (a refused try, a double tap, a reload) finds
 * the stored file instead of storing a second; nothing on the phone decides the name.
 */
async function storePhoto(admin: SupabaseClient, orgId: string, subject: InPersonSubject, repUserId: string, dataUrl: string): Promise<string | null> {
  const m = /^data:image\/(jpeg|png|webp);base64,(.+)$/.exec(dataUrl)
  if (!m) return null
  const bytes = Buffer.from(m[2], 'base64')
  const ext = m[1] === 'jpeg' ? 'jpg' : m[1]
  const path = `org/${orgId}/signing/${subject.kind}/${subject.id}_photo_${repUserId}_${sha256Hex(bytes).slice(0, 24)}.${ext}`
  const { error } = await admin.storage.from('files').upload(path, bytes, { contentType: `image/${m[1]}`, upsert: false })
  if (error && !/already exists|duplicate|resource already/i.test(`${error.message} ${(error as { statusCode?: string }).statusCode ?? ''}`)) {
    console.error('[in-person] photo upload failed', error.message)
    return null
  }
  return path
}

/**
 * THE gate before a signature taken in person counts. Order: staff contact (bell) → e-sign consent (always in person, current version) → the code (company setting) → photo stored.
 */
export async function checkInPerson(
  admin: SupabaseClient,
  a: {
    orgId: string
    actor: { id: string; name: string }
    input: InPersonInput
    subject: InPersonSubject
    documentTitle: string
    ip: string | null
    userAgent: string | null
    /** Where the office bell points (the deal / record). */
    link: string
    now?: Date
  }
): Promise<{ ok: true; evidence: InPersonEvidence } | InPersonRefusal> {
  const now = a.now ?? new Date()
  const staff = await refuseStaffContact(admin, a.orgId, { email: a.input.customerEmail, phone: a.input.customerPhone }, { actorUserId: a.actor.id, actorName: a.actor.name, link: a.link, what: a.documentTitle })
  if (!staff.ok) return staff
  const consent = consentCheck(true, a.input.consent)
  if (!consent.ok) return { ok: false, status: 400, code: consent.code, error: consent.error }
  const settings = await loadSigningSettings(admin, a.orgId)
  let codeVerifiedAt: string | null = null
  let codeSentTo: string | null = null
  if (settings.inPersonCode) {
    const v = await verifyInPersonCode(admin, { orgId: a.orgId, subject: a.subject, code: a.input.code, now })
    if (!v.ok) return v
    codeVerifiedAt = v.verifiedAt
    codeSentTo = v.sentTo
  }
  const photoPath = a.input.photo ? await storePhoto(admin, a.orgId, a.subject, a.actor.id, a.input.photo) : null
  return {
    ok: true,
    evidence: {
      version: 1,
      repUserId: a.actor.id,
      repName: a.actor.name,
      customerEmail: a.input.customerEmail,
      customerPhone: a.input.customerPhone,
      consentVersion: consent.version as string,
      consentAt: now.toISOString(),
      gps: a.input.gps,
      ip: a.ip ? a.ip.slice(0, 80) : null,
      userAgent: a.userAgent ? a.userAgent.slice(0, 300) : null,
      codeVerifiedAt,
      codeSentTo,
      photoPath,
    },
  }
}

/* ------------------------------------------------------------------------------------------------------------------ *
 * A door-sold quote's envelope + evidence (doc_kind 'quote', doc_id = proposal id). Needs migration 202612210040; before it
 * every call here quietly does nothing (the certificate is still made from the evidence on the approval).
 * ------------------------------------------------------------------------------------------------------------------ */

async function quoteEnvelope(admin: SupabaseClient, orgId: string, proposalId: string): Promise<EnvelopeRow | null> {
  const db = orgDb(admin, orgId)
  const find = async () => db.from('signing_envelopes').select('*').eq('doc_kind', 'quote').eq('doc_id', proposalId).maybeSingle()
  const found = await find()
  if (found.error) return null
  if (found.data) return found.data as EnvelopeRow
  const { data, error } = await db.from('signing_envelopes').insert({ doc_kind: 'quote', doc_id: proposalId, provider: 'native', status: 'sent', signers: [], documents: [], sent_at: new Date().toISOString() }).select('*').single()
  if (!error && data) return data as EnvelopeRow
  if (error?.code === '23505') return ((await find()).data as EnvelopeRow | null) ?? null
  // 23514 = the doc_kind check without 'quote' (migration not applied): no envelope, no events.
  return null
}

async function recordQuoteEvent(admin: SupabaseClient, orgId: string, proposalId: string, e: Omit<SigningEventRow, 'org_id' | 'envelope_id' | 'doc_kind' | 'doc_id'>): Promise<void> {
  const env = await quoteEnvelope(admin, orgId, proposalId)
  if (!env) return
  await recordSigningEvent(admin, { ...e, org_id: orgId, envelope_id: env.id, doc_kind: 'quote', doc_id: proposalId })
}

/**
 * After a door-sold quote signed in person is approved and its PDF is STORED (called from finalizeApproval right after the PDF,
 * so it follows the one runner that holds the finalize lease): the signed/consent/completed events, the certificate (its own PDF
 * at `org/<org>/quotes/<approval>_certificate.pdf`, made once: the bucket refuses a second write and the stored one is kept;
 * never made without the signed PDF's hash), and the filing on the customer (claimed on the envelope's `filed_at` first).
 * Any failure rings the office; it never undoes the sale.
 */
export async function completeInPersonQuote(
  admin: SupabaseClient,
  a: {
    orgId: string
    proposalId: string
    approvalId: string
    /** The approval's contract (a quote with one-time work), else null (plan-only: filed as 'quote_approval'). */
    contractId: string | null
    evidence: InPersonEvidence
    signerName: string
    signedAt: string
    pdfPath: string
    documentTitle: string
    documentNumber: string | null
    customerId: string | null
    /** Where the office bell points. */
    link: string
  }
): Promise<{ ok: true; certificatePath: string; filed: FiledAs | 'no_customer' } | { ok: false; error: string }> {
  const bell = (title: string, body: string) => ringOffice(admin, a.orgId, { type: 'signed_copy_not_filed', title, body, link: a.link, data: { approval_id: a.approvalId } })
  try {
    const ev = a.evidence
    const { data: pdfBlob } = await admin.storage.from('files').download(a.pdfPath)
    if (!pdfBlob) {
      await bell('Certificate not made', `The signed soft wash PDF for ${a.signerName} could not be read back, so its certificate was not made. The sale stands; ask support to make the certificate again.`)
      return { ok: false, error: 'signed PDF unreadable' }
    }
    const sha = sha256Hex(Buffer.from(await (pdfBlob as Blob).arrayBuffer()))
    const env = await quoteEnvelope(admin, a.orgId, a.proposalId)
    const base = env ? { org_id: a.orgId, envelope_id: env.id, doc_kind: 'quote' as const, doc_id: a.proposalId } : null
    if (base) {
      await recordSigningEvent(admin, { ...base, event: 'consent_given', signer_key: 'customer', actor_type: 'signer', actor_name: a.signerName, ip: ev.ip, user_agent: ev.userAgent, consent_version: ev.consentVersion, created_at: ev.consentAt })
      await recordSigningEvent(admin, { ...base, event: 'signed', signer_key: 'customer', actor_type: 'staff', actor_user_id: ev.repUserId, actor_name: a.signerName, actor_email: ev.customerEmail, ip: ev.ip, user_agent: ev.userAgent, consent_version: ev.consentVersion, created_at: a.signedAt, meta: { inPerson: true, repUserId: ev.repUserId, codeVerified: !!ev.codeVerifiedAt, gps: ev.gps } })
      await recordSigningEvent(admin, { ...base, event: 'completed', actor_type: 'system', created_at: a.signedAt })
    }
    const events = base
      ? (await listSigningEvents(admin, a.orgId, base.envelope_id)).map((e) => ({ event: e.event, actor_type: e.actor_type, actor_name: e.actor_name, ip: e.ip, created_at: e.created_at, meta: e.meta }))
      : [
          ...(ev.codeVerifiedAt ? [{ event: 'code_verified' as const, actor_type: 'signer' as const, actor_name: a.signerName, ip: ev.ip, created_at: ev.codeVerifiedAt }] : []),
          { event: 'consent_given' as const, actor_type: 'signer' as const, actor_name: a.signerName, ip: ev.ip, created_at: ev.consentAt },
          { event: 'signed' as const, actor_type: 'staff' as const, actor_name: a.signerName, ip: ev.ip, created_at: a.signedAt },
          { event: 'completed' as const, actor_type: 'system' as const, actor_name: null, ip: null, created_at: a.signedAt },
        ]
    const brand = await getDocumentBrand(admin, a.orgId)
    const hashedAt = new Date().toISOString()
    const pdf = buildCertificatePdf({
      brand,
      certificateId: env?.id || a.approvalId,
      documentTitle: a.documentTitle,
      documentNumber: a.documentNumber,
      documentSha256: sha,
      hashedAt,
      provider: 'native',
      sentAt: null,
      signers: [{ role: 'customer', name: a.signerName, email: ev.customerEmail, order: 0, status: 'signed', signedAt: a.signedAt }],
      evidence: { customer: { ip: ev.ip, userAgent: ev.userAgent, consentVersion: ev.consentVersion, consentAt: ev.consentAt } },
      events,
      generatedAt: hashedAt,
      inPerson: ev,
    })
    const certificatePath = `org/${a.orgId}/quotes/${a.approvalId}_certificate.pdf`
    const { error } = await admin.storage.from('files').upload(certificatePath, pdf, { contentType: 'application/pdf', upsert: false })
    const exists = !!error && /already exists|duplicate|resource already/i.test(`${error.message} ${(error as { statusCode?: string }).statusCode ?? ''}`)
    if (error && !exists) {
      await bell('Certificate not made', `The certificate for ${a.signerName}'s soft wash signature could not be stored. The sale stands; ask support to make the certificate again.`)
      return { ok: false, error: `certificate upload: ${error.message}` }
    }
    const db = orgDb(admin, a.orgId)
    if (!exists && base && env) {
      await db.from('signing_envelopes').update({ status: 'completed', completed_at: a.signedAt, consent_version: ev.consentVersion, pdf_sha256: sha, pdf_hashed_at: hashedAt, certificate_path: certificatePath, certificate_sha256: sha256Hex(pdf), documents: [{ role: 'agreement', title: a.documentTitle, storagePath: a.pdfPath, sha256: sha }, { role: 'certificate', title: `Certificate of completion — ${a.documentTitle}`, storagePath: certificatePath, sha256: sha256Hex(pdf) }], signers: [{ role: 'customer', name: a.signerName, email: ev.customerEmail, order: 0, status: 'signed', signedAt: a.signedAt }] }).eq('id', env.id).is('certificate_path', null)
      await recordSigningEvent(admin, { ...base, event: 'certificate_issued', actor_type: 'system', meta: { sha256: sha256Hex(pdf) } })
    }

    // Filed on the customer (protected): the signed PDF (agreement + two notices) and the certificate. Claimed first on the
    // envelope (two devices cannot both file); without the migration there is no envelope and the storage-path check stands alone.
    if (!a.customerId) {
      await bell('Signed copy couldn’t be filed', `${a.signerName}'s signed soft wash agreement has no customer to file it on. File it by hand.`)
      return { ok: true, certificatePath, filed: 'no_customer' }
    }
    if (env) {
      const { data: claimed } = await db.from('signing_envelopes').update({ filed_at: new Date().toISOString() }).eq('id', env.id).is('filed_at', null).select('id')
      if ((claimed ?? []).length !== 1) return { ok: true, certificatePath, filed: 'linked' }
    }
    const filed = await fileSignedCopies(admin, {
      orgId: a.orgId,
      customerId: a.customerId,
      linkedRecordType: a.contractId ? 'contract' : 'quote_approval',
      linkedRecordId: a.contractId ?? a.approvalId,
      uploadedBy: ev.repUserId,
      path: a.pdfPath,
      certificatePath,
      title: a.documentTitle,
    })
    if (filed === 'failed') {
      if (env) await db.from('signing_envelopes').update({ filed_at: null }).eq('id', env.id)
      await bell('Signed copy couldn’t be filed', `${a.signerName}'s signed soft wash agreement and certificate could not be filed on the customer. File them by hand.`)
    } else if (base) {
      await recordSigningEvent(admin, { ...base, event: 'filed', actor_type: 'system', meta: { customerId: a.customerId, filedAs: filed } })
    }
    return { ok: true, certificatePath, filed }
  } catch (e) {
    console.error('[in-person] quote completion failed', e)
    await bell('Certificate not made', `Finishing ${a.signerName}'s soft wash signature failed. The sale stands; ask support to make the certificate again.`)
    return { ok: false, error: e instanceof Error ? e.message : 'unknown' }
  }
}
