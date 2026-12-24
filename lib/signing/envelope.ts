/**
 * Envelopes (server only): the ONE lifecycle record per document sent for signature. The contract / change-order ROW stays the
 * source of truth for its own status (every sales and payroll reader filters on it); the envelope mirrors it and carries what
 * the row has no place for — provider, who/why for a void or decline, reminders, the SHA-256s, the certificate.
 *
 * Envelopes are made lazily by `ensureEnvelope` from the row, so a document that was sent months ago works with no backfill.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { agreementNamesFor } from '@/lib/contracts/agreement-names'
import { agreementTitle, DEFAULT_AGREEMENT_NAME } from '@/lib/contracts/terms'
import { loadOrgProfileStrict, t } from '@/lib/org-profile'
import { isMissingTable } from '@/lib/supabase/errors'
import { SIGNING_TABLES } from '@/lib/signing-tokens'
import { recordSigningEvent } from '@/lib/signing/events'
import type { EnvelopeDocument, EnvelopeRow, EnvelopeSigner, EnvelopeStatus, SigningKind } from '@/lib/signing/types'

export const SIGNING_KINDS: readonly SigningKind[] = ['contract', 'change-order']
export function isSigningKind(v: unknown): v is SigningKind {
  return v === 'contract' || v === 'change-order'
}

type DocRow = Record<string, any>

/**
 * Plain-words title of the document, for the certificate, emails and the status line. `installName` = the company's word for
 * its installation agreement at the moment the title is FROZEN (see `contractDocumentTitle`); default "Installation Agreement".
 */
export function documentTitle(kind: SigningKind, row: DocRow, installName: string = DEFAULT_AGREEMENT_NAME): string {
  if (kind === 'change-order') return `Change Order ${row.co_number ?? ''}`.trim()
  return agreementTitle(row.agreement_type || 'installation', installName)
}

/** The title an envelope froze for its agreement document (null = none stored). */
export function envelopeTitle(env: Pick<EnvelopeRow, 'documents'> | null | undefined): string | null {
  const d = (env?.documents ?? []).find((x) => x?.role === 'agreement')
  const title = typeof d?.title === 'string' ? d.title.trim() : ''
  return title || null
}

/**
 * The agreement name a contract gets when its envelope is first made. A document not yet signed takes the company's
 * CURRENT word; an online quote approval, the name its snapshot recorded. A contract already signed when its envelope is first
 * made was signed before envelopes existed (every newer signing makes its envelope when the link is sent or opened): it was
 * signed as the default "Installation Agreement" and keeps it, whatever the company calls its agreement today.
 */
async function installNameFor(admin: SupabaseClient, kind: SigningKind, row: DocRow): Promise<string> {
  if (kind !== 'contract' || (row.agreement_type || 'installation') !== 'installation') return DEFAULT_AGREEMENT_NAME
  if (row.quote_approval_id) return (await agreementNamesFor(admin, String(row.org_id), [String(row.id)])).get(String(row.id)) ?? DEFAULT_AGREEMENT_NAME
  if (row.customer_signed_at) return DEFAULT_AGREEMENT_NAME
  const { profile, ok } = await loadOrgProfileStrict(admin, row.org_id ? String(row.org_id) : null)
  if (!ok) throw new Error('signing envelope: the company agreement name could not be read')
  return t(profile, 'agreement')
}

/**
 * The ONE title a sent or signed document carries on everything the customer gets (signing page, signed PDF, emails,
 * certificate): what its envelope froze; with no envelope yet, what `ensureEnvelope` would freeze. Staff lists show the
 * same name (lib/contracts/agreement-names.ts). THROWS when the name cannot be read: a stored PDF or an
 * email must wait and be tried again, never go out under a guessed name.
 */
export async function contractDocumentTitle(admin: SupabaseClient, kind: SigningKind, row: DocRow): Promise<string> {
  const found = await findEnvelope(admin, kind, String(row.org_id), String(row.id))
  const frozen = found && found !== 'not_ready' ? envelopeTitle(found) : null
  if (frozen) return frozen
  return documentTitle(kind, row, await installNameFor(admin, kind, row))
}

/** Pure: the envelope a document row describes today (what ensureEnvelope stores for a document that has none yet). */
export function deriveEnvelope(kind: SigningKind, row: DocRow, installName: string = DEFAULT_AGREEMENT_NAME) {
  const signed = !!row.customer_signed_at
  const status: EnvelopeStatus = signed && (row.status === 'completed' || row.status === 'voided') ? 'completed' : row.status === 'voided' ? 'voided' : 'sent'
  const signers: EnvelopeSigner[] = []
  if (row.rep_name) {
    signers.push({ role: 'company', name: String(row.rep_name), email: null, order: 0, status: row.rep_signature_data || row.rep_signed_at ? 'signed' : 'pending', signedAt: row.rep_signed_at ?? row.signed_at ?? null })
  }
  signers.push({
    role: 'customer',
    name: String(row.customer_print_name || row.customer_name || ''),
    email: row.customer_email ?? null,
    order: 1,
    status: signed ? 'signed' : 'pending',
    signedAt: row.customer_signed_at ?? null,
  })
  const path = String(row.pdf_storage_path || row.pdf_url || '').trim() || null
  const documents: EnvelopeDocument[] = [{ role: 'agreement', title: documentTitle(kind, row, installName), storagePath: path, sha256: null }]
  return {
    status,
    signers,
    documents,
    sent_at: (kind === 'change-order' ? row.sent_at : null) ?? row.created_at ?? null,
    completed_at: signed ? row.customer_signed_at : null,
    consent_version: row.consent_version ?? null,
  }
}

export async function loadDocRow(admin: SupabaseClient, kind: SigningKind, orgId: string, docId: string): Promise<DocRow | null> {
  const { data } = await admin.from(SIGNING_TABLES[kind]).select('*').eq('id', docId).eq('org_id', orgId).maybeSingle()
  return (data as DocRow | null) ?? null
}

export async function findEnvelope(admin: SupabaseClient, kind: SigningKind, orgId: string, docId: string): Promise<EnvelopeRow | null | 'not_ready'> {
  const { data, error } = await admin
    .from('signing_envelopes')
    .select('*')
    .eq('org_id', orgId)
    .eq('doc_kind', kind)
    .eq('doc_id', docId)
    .maybeSingle()
  if (error) {
    if (isMissingTable(error)) return 'not_ready'
    throw new Error(`signing envelope: ${error.message}`)
  }
  return (data as EnvelopeRow | null) ?? null
}

/**
 * READ-ONLY view of the envelope (the staff status panel): the stored envelope, or the one the row would get, with nothing
 * written. A GET never creates records; envelopes are made on write paths (send, resend, sign, complete).
 */
export async function peekEnvelope(admin: SupabaseClient, kind: SigningKind, row: DocRow): Promise<EnvelopeRow | 'not_ready'> {
  const found = await findEnvelope(admin, kind, String(row.org_id), String(row.id))
  if (found === 'not_ready') return 'not_ready'
  if (found) return found
  const d = deriveEnvelope(kind, row, await installNameFor(admin, kind, row))
  return {
    id: '', org_id: String(row.org_id), doc_kind: kind, doc_id: String(row.id), provider: 'native', provider_ref: null,
    status: d.status, signers: d.signers, documents: d.documents, fields: [], sent_at: d.sent_at, first_viewed_at: null,
    completed_at: d.completed_at, declined_at: null, decline_reason: null, voided_at: null, voided_by: null, void_reason: null,
    reminder_count: 0, last_reminder_at: null, consent_version: d.consent_version, pdf_sha256: null, pdf_hashed_at: null,
    certificate_path: null, certificate_sha256: null, filed_at: null, copies_sent_at: null,
    created_at: String(row.created_at ?? ''), updated_at: String(row.updated_at ?? row.created_at ?? ''),
  } as EnvelopeRow
}

/** The envelope for this document row, made from the row when it has none yet. 'not_ready' = migration 202611200010 not applied. */
export async function ensureEnvelope(admin: SupabaseClient, kind: SigningKind, row: DocRow): Promise<EnvelopeRow | 'not_ready'> {
  const orgId = String(row.org_id)
  const found = await findEnvelope(admin, kind, orgId, String(row.id))
  if (found === 'not_ready') return 'not_ready'
  const env = found ?? (await insertEnvelope(admin, kind, row))
  if (env === 'not_ready') return 'not_ready'
  return reconcileEnvelope(admin, kind, row, env)
}

async function insertEnvelope(admin: SupabaseClient, kind: SigningKind, row: DocRow): Promise<EnvelopeRow | 'not_ready'> {
  // The agreement's name is frozen here, once (the envelope's documents[].title).
  const d = deriveEnvelope(kind, row, await installNameFor(admin, kind, row))
  const { data, error } = await admin
    .from('signing_envelopes')
    .insert({
      org_id: row.org_id,
      doc_kind: kind,
      doc_id: row.id,
      provider: 'native',
      status: d.status,
      signers: d.signers,
      documents: d.documents,
      sent_at: d.sent_at,
      completed_at: d.completed_at,
      consent_version: d.consent_version,
    })
    .select('*')
    .single()
  if (!error && data) return data as EnvelopeRow
  if (error && isMissingTable(error)) return 'not_ready'
  // Two requests made it at once: the other one's row is the envelope.
  const again = await findEnvelope(admin, kind, String(row.org_id), String(row.id))
  if (again && again !== 'not_ready') return again
  throw new Error(`signing envelope: ${error?.message ?? 'could not create'}`)
}

/**
 * The document row is the truth for its own status: a contract voided by the existing supersede / cancel paths (not through
 * the engine) is voided here too, so the office never sees "Sent" on a dead link. Writes nothing when they already agree.
 */
async function reconcileEnvelope(admin: SupabaseClient, kind: SigningKind, row: DocRow, env: EnvelopeRow): Promise<EnvelopeRow> {
  const signed = !!row.customer_signed_at
  if ((env.status === 'sent' || env.status === 'viewed') && row.status === 'voided' && !signed) {
    const at = row.updated_at || new Date().toISOString()
    const { data } = await admin
      .from('signing_envelopes')
      .update({ status: 'voided', voided_at: at, void_reason: env.void_reason ?? 'Replaced by a newer agreement or closed by the office', updated_at: new Date().toISOString() })
      .eq('id', env.id)
      .eq('org_id', env.org_id)
      .in('status', ['sent', 'viewed'])
      .select('*')
    await recordSigningEvent(admin, { org_id: env.org_id, envelope_id: env.id, doc_kind: kind, doc_id: env.doc_id, event: 'voided', actor_type: 'system', meta: { reason: 'superseded_or_closed' } })
    return ((data as EnvelopeRow[] | null)?.[0] as EnvelopeRow | undefined) ?? { ...env, status: 'voided' }
  }
  if ((env.status === 'sent' || env.status === 'viewed') && row.status === 'completed' && signed) {
    const { data } = await admin
      .from('signing_envelopes')
      .update({ status: 'completed', completed_at: row.customer_signed_at, updated_at: new Date().toISOString() })
      .eq('id', env.id)
      .eq('org_id', env.org_id)
      .in('status', ['sent', 'viewed'])
      .select('*')
    return ((data as EnvelopeRow[] | null)?.[0] as EnvelopeRow | undefined) ?? { ...env, status: 'completed', completed_at: row.customer_signed_at }
  }
  return env
}

/** Conditional patch of one envelope; returns the new row, or null when its `onlyWhen` guard no longer matched. */
export async function patchEnvelope(
  admin: SupabaseClient,
  env: Pick<EnvelopeRow, 'id' | 'org_id'>,
  patch: Record<string, unknown>,
  guard?: { status?: EnvelopeStatus[]; isNull?: string }
): Promise<EnvelopeRow | null> {
  let q = admin
    .from('signing_envelopes')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', env.id)
    .eq('org_id', env.org_id)
  if (guard?.status) q = q.in('status', guard.status)
  if (guard?.isNull) q = q.is(guard.isNull, null)
  const { data, error } = await q.select('*')
  if (error) {
    console.error('[signing] envelope update failed', error.message)
    return null
  }
  return ((data as EnvelopeRow[] | null)?.[0] as EnvelopeRow | undefined) ?? null
}
