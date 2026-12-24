import type { SupabaseClient } from '@supabase/supabase-js'

import { DEFAULT_AGREEMENT_NAME } from '@/lib/contracts/terms'
import { formatDate } from '@/lib/format'
import { getOrgBrandResult, usesOriginalCompanyAssets } from '@/lib/org-brand'
import { loadOrgFeatures } from '@/lib/org-features'
import { approvalAuthorizesWork, loadOrgProfile, t } from '@/lib/org-profile'
import { loadOrgTimeZone } from '@/lib/org-time-zone'
import { maySendForms, mayManageSavedForms, signingReadScope } from '@/lib/signing/access'
import { agreementFormState, agreementFormTitle, isAgreementForm, type AgreementFormRequest, type AgreementFormView } from '@/lib/signing/agreement-form'
import { listSigningRequests } from '@/lib/signing/requests/list'
import { isSuperAdmin } from '@/lib/super-admin'
import { orgDb } from '@/lib/supabase/org-db'
import { ymdInZone } from '@/lib/timezone'

type Who = { id: string; org_id: string; role: string; custom_role_id?: string | null; is_super_admin?: boolean | null }

/**
 * The company's separate agreement, one per approved quote found (newest first). Only for a company whose customers approve quotes
 * online and that has no built-in contracts, and only for people who may read or send forms; everyone else gets []. The caller has
 * already checked that the person may open the record. A failed read never says "Not sent" (someone would send it twice).
 */
export async function loadAgreementForms(admin: SupabaseClient, who: Who, on: { proposalId: string } | { jobId: string } | { opportunityId: string }): Promise<AgreementFormView[]> {
  const orgId = who.org_id
  try {
    const features = await loadOrgFeatures(admin, orgId)
    if (!features.quoteApproval) return []
    const [profile, brand] = await Promise.all([loadOrgProfile(admin, orgId), getOrgBrandResult(admin, orgId)])
    if (!brand.ok || !approvalAuthorizesWork(profile, true, usesOriginalCompanyAssets(brand.brand))) return []
    const [scope, maySend] = await Promise.all([signingReadScope(admin, who), maySendForms(admin, orgId, who)])
    if (!scope) return []

    const db = orgDb(admin, orgId)
    const cols = 'proposal_id, opportunity_id, job_id, approved_at'
    const base = db.from('quote_approvals').select(cols)
    const found = await ('proposalId' in on ? base.eq('proposal_id', on.proposalId) : 'jobId' in on ? base.eq('job_id', on.jobId) : base.eq('opportunity_id', on.opportunityId)).order('approved_at', { ascending: false }).limit(20)
    if (found.error) throw new Error(found.error.message)
    const mine = (found.data ?? []) as Array<{ proposal_id: string; opportunity_id: string | null; job_id: string | null }>
    if (mine.length === 0) return []
    const dealId = mine[0].opportunity_id
    // Every approved quote of the deal: a form that names another one is not this one's.
    const deal = dealId ? await db.from('quote_approvals').select('proposal_id').eq('opportunity_id', dealId) : { data: [], error: null }
    const ids = Array.from(new Set([...mine.map((a) => a.proposal_id), ...((deal.data ?? []) as Array<{ proposal_id: string }>).map((a) => a.proposal_id)]))
    // What each form was sent for (the append-only "sent" record): found even when the form is not on the deal.
    const sentFor = await db.from('signing_events').select('doc_id, meta').eq('event', 'sent').in('meta->>quote_id', ids)
    const quoteOf = new Map(((sentFor.data ?? []) as Array<{ doc_id: string; meta: { quote_id?: string } | null }>).map((e) => [e.doc_id, String(e.meta?.quote_id)]))
    const [props, opp, forms, onDeal, linked, timeZone] = await Promise.all([
      db.from('proposals').select('id, proposal_number, status, customer_name, customer_email, estimate_source_key').in('id', ids),
      dealId ? db.from('opportunities').select('customer_id').eq('id', dealId).maybeSingle() : Promise.resolve({ data: null, error: null }),
      db.from('signature_templates').select('id, name').is('archived_at', null),
      // The state is said to everyone who may work with forms; only the link to a request follows who may read it.
      dealId ? listSigningRequests(admin, { orgId, userId: who.id, seeAll: true, opportunityId: dealId, limit: 200 }) : Promise.resolve({ ok: true as const, limit: 0, requests: [] }),
      quoteOf.size > 0 ? listSigningRequests(admin, { orgId, userId: who.id, seeAll: true, ids: Array.from(quoteOf.keys()), limit: 200 }) : Promise.resolve({ ok: true as const, limit: 0, requests: [] }),
      loadOrgTimeZone(admin, orgId),
    ])
    for (const r of [deal, props, opp, forms]) if (r.error) throw new Error(r.error.message)
    const quotes = (props.data ?? []) as Array<{ id: string; proposal_number: string | null; status: string | null; customer_name: string | null; customer_email: string | null; estimate_source_key?: string | null }>
    const templates = (forms.data ?? []) as Array<{ id: string; name: string }>
    const word = t(profile, 'agreement')
    const name = word === DEFAULT_AGREEMENT_NAME ? 'Agreement' : word
    const named = templates.filter((f) => f.name.trim().toLowerCase() === name.toLowerCase())
    const mayUpload = templates.length === 0 && isSuperAdmin(who as never) && (await mayManageSavedForms(admin, who))
    const customerId = (opp.data as { customer_id?: string | null } | null)?.customer_id ?? null

    const out: AgreementFormView[] = []
    for (const a of mine) {
      const q = quotes.find((x) => x.id === a.proposal_id)
      // A door soft wash is signed on the spot with its own agreement and notices.
      if (!q || q.status === 'declined' || String(q.estimate_source_key ?? '').startsWith('softwash:')) continue
      const quoteNumber = q.proposal_number == null ? null : String(q.proposal_number)
      const view = { quoteId: q.id, name, quoteNumber }
      if (sentFor.error || !onDeal.ok || !linked.ok) {
        out.push({ ...view, state: 'unknown', label: 'Could not check. Reload to try again.', openHref: null, send: null, uploadHref: null })
        continue
      }
      const dealIds = new Set(onDeal.requests.map((r) => r.id))
      const all = Array.from(new Map([...onDeal.requests, ...linked.requests].map((r) => [r.id, r as unknown as AgreementFormRequest])).values())
      const otherNumbers = quotes.filter((x) => x.id !== q.id && x.status !== 'declined').map((x) => String(x.proposal_number ?? ''))
      const rows = all.filter((r) => isAgreementForm(r, { quoteId: q.id, name, quoteNumber, otherNumbers, templateIds: named.map((f) => f.id), sentFor: quoteOf.get(r.id) ?? null, onDeal: dealIds.has(r.id) }))
      const s = agreementFormState(rows)
      const label = s.state === 'signed' ? `Signed ${formatDate(ymdInZone(new Date(s.signedAt as string), timeZone))}` : { not_sent: 'Not sent', sent: 'Sent', declined: 'Declined', expired: 'Expired' }[s.state]
      const sendable = maySend && (s.state === 'not_sent' || s.state === 'declined')
      out.push({
        ...view,
        state: s.state,
        label,
        openHref: s.request && (scope === 'all' || s.request.created_by === who.id) ? `/signing?open=${s.request.id}` : null,
        send: sendable && templates.length > 0 ? { customerId, opportunityId: a.opportunity_id, jobId: a.job_id, name: q.customer_name, email: q.customer_email, title: agreementFormTitle(name, quoteNumber), templateId: named.length === 1 ? named[0].id : null, quoteId: q.id } : null,
        uploadHref: sendable && mayUpload ? '/signing/templates/new' : null,
      })
    }
    return out
  } catch (e) {
    console.error('[agreement form] not readable', orgId, e)
    return []
  }
}
