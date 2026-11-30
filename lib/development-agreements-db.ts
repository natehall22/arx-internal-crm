/** Development agreements, server side (rules in lib/development-agreements.ts). Everything company-scoped through orgDb. */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { AGREEMENT_NEEDED, agreementKey, agreementStatusFrom, type AgreementRequestFacts, type AgreementStatus } from '@/lib/development-agreements'
import { listDevelopments } from '@/lib/developments-db'
import { developmentKey } from '@/lib/properties'
import { ymdInZone } from '@/lib/service-plans'
import { isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

const asRows = <T,>(v: unknown) => (Array.isArray(v) ? (v as T[]) : [])

/** Status per builder + development (`agreementKey`). A database without the table says "needed" everywhere (nothing breaks). */
export async function loadAgreementStatuses(admin: SupabaseClient, orgId: string, customerId?: string | null): Promise<Map<string, AgreementStatus>> {
  const db = orgDb(admin, orgId)
  let q = db.from('development_agreements').select('customer_id, community_key, signature_request_id').limit(5000)
  if (customerId) q = q.eq('customer_id', customerId)
  const { data, error } = await q
  if (error) {
    if (isMissingTable(error)) return new Map()
    throw new Error(`development agreements: ${error.message}`)
  }
  const links = asRows<{ customer_id: string; community_key: string; signature_request_id: string }>(data)
  const facts = new Map<string, AgreementRequestFacts>()
  const ids = Array.from(new Set(links.map((l) => l.signature_request_id)))
  for (let i = 0; i < ids.length; i += 100) {
    const { data: reqs, error: reqErr } = await db.from('signature_requests').select('id, status, expires_at, completed_at, created_at').in('id', ids.slice(i, i + 100))
    if (reqErr) throw new Error(`development agreements: ${reqErr.message}`)
    for (const r of asRows<AgreementRequestFacts>(reqs)) facts.set(r.id, r)
  }
  // Signed means the BUILDER signed: at least one non-company signer with status signed (a company countersigner alone does not count).
  const builderSigned = new Set<string>()
  for (let i = 0; i < ids.length; i += 100) {
    const { data: signers, error: sErr } = await db.from('signature_request_signers').select('request_id, is_company, status').in('request_id', ids.slice(i, i + 100))
    if (sErr) throw new Error(`development agreements: ${sErr.message}`)
    for (const sg of asRows<{ request_id: string; is_company: boolean; status: string }>(signers)) if (!sg.is_company && sg.status === 'signed') builderSigned.add(sg.request_id)
  }
  for (const f of Array.from(facts.values())) f.builder_signed = builderSigned.has(f.id)
  const tz = await loadOrgTimeZone(admin, orgId)
  const by = new Map<string, AgreementRequestFacts[]>()
  for (const l of links) {
    const f = facts.get(l.signature_request_id)
    if (f) by.set(`${l.customer_id}|${l.community_key}`, [...(by.get(`${l.customer_id}|${l.community_key}`) ?? []), f])
  }
  const out = new Map<string, AgreementStatus>()
  for (const [k, reqs] of Array.from(by.entries())) out.set(k, agreementStatusFrom(reqs, (iso) => ymdInZone(new Date(iso), tz)))
  return out
}

export async function agreementStatusFor(admin: SupabaseClient, orgId: string, customerId: string, community: string): Promise<AgreementStatus> {
  return (await loadAgreementStatuses(admin, orgId, customerId)).get(agreementKey(customerId, community)) ?? AGREEMENT_NEEDED
}

/**
 * Before a new agreement is sent: the builder must really have lots in that development (so a typed name cannot invent one),
 * and the development must not already be signed or waiting.
 */
export async function checkAgreementSend(admin: SupabaseClient, orgId: string, customerId: string, community: string): Promise<{ ok: true; name: string } | { ok: false; status: number; error: string }> {
  const known = (await listDevelopments(admin, orgId, customerId)).find((d) => d.key === developmentKey(community))
  if (!known) return { ok: false, status: 404, error: 'That development is not on this builder’s lots' }
  const s = await agreementStatusFor(admin, orgId, customerId, known.name)
  if (s.state === 'signed') return { ok: false, status: 409, error: 'This development already has a signed agreement' }
  if (s.state === 'sent') return { ok: false, status: 409, error: 'An agreement for this development was already sent and is waiting. Resend it from Signing.' }
  return { ok: true, name: known.name }
}

export async function linkDevelopmentAgreement(admin: SupabaseClient, orgId: string, userId: string | null, a: { customerId: string; community: string; requestId: string }): Promise<boolean> {
  const { error } = await orgDb(admin, orgId).from('development_agreements').insert({ customer_id: a.customerId, community: a.community.slice(0, 120), community_key: developmentKey(a.community).slice(0, 120), signature_request_id: a.requestId, created_by: userId })
  if (error) console.error('[development-agreement] could not link the request', error)
  return !error
}

/** Sending is contracts:send AND the company's "send your own documents" switch (the same two rules the send route enforces). */
export async function maySendDevelopmentAgreement(admin: SupabaseClient, orgId: string, user: { id: string; role: string; custom_role_id?: string | null }): Promise<boolean> {
  const [{ canSendDocuments }, { loadSigningSettings }] = await Promise.all([import('@/lib/signing/access'), import('@/lib/signing/settings-server')])
  return (await canSendDocuments(admin, user)) && (await loadSigningSettings(admin, orgId)).customDocuments === true
}
