import { NextRequest, NextResponse } from 'next/server'

import { proposalHiddenFrom } from '@/lib/category-scope'
import { checkAgreementSend, linkDevelopmentAgreement } from '@/lib/development-agreements-db'
import { voidRequest } from '@/lib/signing/requests/sign'
import { firstForeignRef, orgDb } from '@/lib/supabase/org-db'
import { canSendDocuments, signingReadScope } from '@/lib/signing/access'
import { listSigningRequests } from '@/lib/signing/requests/list'
import { createRequest, inviteSigners, type NewSigner } from '@/lib/signing/requests/db'
import { applySenderValues } from '@/lib/signing/requests/prefill'
import { adoptUploadedPdf } from '@/lib/signing/requests/store'
import { cleanSigningOrder, firstWave, reorderRoles, type SigningOrder } from '@/lib/signing/requests/types'
import { loadSigningSettings } from '@/lib/signing/settings-server'
import { PRIVATE, staffSigningGate } from '@/lib/signing/staff-gate'
import { tryOrgAppUrl } from '@/lib/company-links'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { tickerWindows } from '@/lib/ticker-windows'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: PRIVATE })

/** GET /api/signing/requests?customerId=&limit= — the company's signature requests, newest first, with each signer's state. */
export async function GET(request: NextRequest) {
  const g = await staffSigningGate(null)
  if ('error' in g) return g.error
  // contracts:view sees the company's documents; a sender without it sees only their own; anyone else nothing.
  const scope = await signingReadScope(g.admin, g.profile)
  if (!scope) return json({ error: 'Forbidden' }, 403)
  const seeAll = scope === 'all'
  const url = new URL(request.url)
  const listed = await listSigningRequests(g.admin, { orgId: g.profile.org_id as string, userId: g.userId, seeAll, customerId: url.searchParams.get('customerId'), limit: Number(url.searchParams.get('limit')) || 100 })
  if (!listed.ok) return json({ ready: false, requests: [] })
  const { limit } = listed
  // The company's week for the Forms ticker (never the phone's clock), and the page size so the screen can say "+" when the page was full.
  const windows = tickerWindows(await loadOrgTimeZone(g.admin, g.profile.org_id as string))
  return json({ ready: true, windows, limit, requests: listed.requests })
}

/**
 * POST /api/signing/requests — multipart: `file` (a PDF; or none when `payload.templateId` is given) + `payload` JSON
 * { title, templateId?, senderValues? ({ [blank label]: value }, for a saved form with sender blanks), roleOrder?, roles, fields, signers: [{roleKey, name, email}], signingOrder?, message?, expiresInDays?, customerId?, opportunityId?, jobId? }.
 * signingOrder 'serial' = "Sign in order" (left out: a saved form's own default, else everyone at once); roleOrder = a saved form's role keys in the sender's order.
 * Stores the PDF, checks the plan, creates the request and emails the signers (all at once, or the first in line).
 */
export async function POST(request: NextRequest) {
  const g = await staffSigningGate(request)
  if ('error' in g) return g.error
  const me = { id: g.userId, role: g.profile.role, custom_role_id: g.profile.custom_role_id }
  if (!(await canSendDocuments(g.admin, me))) return json({ error: 'Forbidden' }, 403)
  const orgId = g.profile.org_id as string
  if (!(await loadSigningSettings(g.admin, orgId)).customDocuments) return json({ error: 'Sending your own documents is turned off for your company.' }, 403)

  let payload: Record<string, any>
  try { payload = await request.json() } catch { return json({ error: 'Bad request' }, 400) }

  // Whose record this is about: all of it must be this company's.
  const refs: Record<string, [string, string]> = {}
  if (payload.customerId) refs.customerId = ['customers', String(payload.customerId)]
  if (payload.opportunityId) refs.opportunityId = ['opportunities', String(payload.opportunityId)]
  if (payload.jobId) refs.jobId = ['production_jobs', String(payload.jobId)]
  if (await firstForeignRef(g.admin, orgId, refs)) return json({ error: 'Not found' }, 404)

  // The company's agreement for an approved quote (the "Send <agreement>" button): the quote must be one this person may open, on this deal.
  let quoteId: string | null = null
  if (payload.quoteId) {
    const id = String(payload.quoteId)
    const { data } = await orgDb(g.admin, orgId).from('proposals').select('id, opportunity_id').eq('id', id).maybeSingle()
    const quote = data as { id: string; opportunity_id: string | null } | null
    if (!quote || (await proposalHiddenFrom(g.admin, g.profile as never, id))) return json({ error: 'Not found' }, 404)
    if (payload.opportunityId && quote.opportunity_id !== String(payload.opportunityId)) return json({ error: 'That quote is on another deal' }, 400)
    payload.opportunityId = quote.opportunity_id
    quoteId = quote.id
  }
  // Sent from a deal with no customer named: the deal's own customer, so the signed copy is filed on them.
  if (!payload.customerId && payload.opportunityId) {
    const { data } = await orgDb(g.admin, orgId).from('opportunities').select('customer_id').eq('id', String(payload.opportunityId)).maybeSingle()
    payload.customerId = (data as { customer_id?: string | null } | null)?.customer_id ?? null
  }

  // A development agreement: a builder's one signature for every lot in a development (lib/development-agreements.ts). It is this same
  // request, plus a link row, so the builder + development must be real and not already signed or waiting.
  let development: string | null = null
  if (payload.development != null && payload.development !== '') {
    if (typeof payload.development !== 'string' || !payload.customerId) return json({ error: 'Pick the builder and the development' }, 400)
    const ok = await checkAgreementSend(g.admin, orgId, String(payload.customerId), payload.development)
    if (!ok.ok) return json({ error: ok.error }, ok.status)
    development = ok.name
  }

  let source: { path: string; sha256: string; pageCount: number }
  let roles = payload.roles
  let fields = payload.fields
  let templateId: string | null = null
  let stampedFrom: string | null = null
  let order: SigningOrder = cleanSigningOrder(payload.signingOrder)
  if (payload.templateId) {
    const { data: t } = await g.admin.from('signature_templates').select('*').eq('org_id', orgId).eq('id', String(payload.templateId)).is('archived_at', null).maybeSingle()
    if (!t) return json({ error: 'Template not found' }, 404)
    // Blanks for the sender's side are stamped into a copy first (the ONE prefill: lib/signing/requests/prefill.ts).
    const prepared = await applySenderValues(g.admin, orgId, t, payload.senderValues)
    if (!prepared.ok) return json({ error: prepared.error }, prepared.status)
    source = { path: prepared.path, sha256: prepared.sha256, pageCount: prepared.pageCount }
    order = cleanSigningOrder(payload.signingOrder, cleanSigningOrder(t.signing_order))
    roles = order === 'serial' ? reorderRoles(Array.isArray(t.roles) ? t.roles : [], payload.roleOrder) : t.roles
    fields = prepared.fields
    templateId = t.id
    stampedFrom = t.source_path
  } else {
    const stored = await adoptUploadedPdf(g.admin, orgId, payload.uploadPath)
    if (!stored.ok) return json({ error: stored.error }, stored.status)
    source = { path: stored.path, sha256: stored.sha256, pageCount: stored.info.pageCount }
  }

  const made = await createRequest(g.admin, {
    orgId, createdBy: g.userId, title: payload.title, sourcePath: source.path, sourceSha256: source.sha256, pageCount: source.pageCount, templateId,
    signingOrder: order, // everyone at once unless the sender switched on "Sign in order" (Nathan, 2026-12-21); the company's countersignature always waits
    message: payload.message, expiresInDays: payload.expiresInDays, roles, fields,
    signers: (Array.isArray(payload.signers) ? payload.signers : []) as NewSigner[], customerId: payload.customerId ?? null, opportunityId: payload.opportunityId ?? null, jobId: payload.jobId ?? null,
  })
  if (!made.ok) {
    // A stamped copy made for this send only is removed again (never the saved form's own file or an upload).
    if (templateId && source.path !== stampedFrom) await g.admin.storage.from('files').remove([source.path])
    return json({ error: made.error }, made.status)
  }
  const { request: row, signers } = made.created
  if (development) {
    // Nothing has been emailed yet: if the link cannot be saved, the request is voided so no unlinked agreement goes out.
    const linked = await linkDevelopmentAgreement(g.admin, orgId, g.userId, { customerId: String(payload.customerId), community: development, requestId: row.id })
    if (!linked) {
      await voidRequest(g.admin, { orgId, requestId: row.id, reason: 'Could not link the development agreement', actor: { userId: g.userId } })
      return json({ error: 'Could not save the development agreement. Development agreements need a database update first (migration 202612010070).' }, 503)
    }
  }
  const tokens = new Map(signers.map((s) => [s.id, s.token]))
  const result = await inviteSigners(g.admin, row, firstWave(row.signing_order, signers), tokens, quoteId)
  const base = await tryOrgAppUrl(orgId, 'signature request links')
  return json({
    id: row.id, sent: result.sent, failed: result.failed,
    links: base ? signers.map((s) => ({ name: s.name, role: s.role_label, url: `${base}/sign/${s.token}` })) : [],
  }, 201)
}
