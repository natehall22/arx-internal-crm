import type { SupabaseClient } from '@supabase/supabase-js'

export type ListedRequest = { id: string; title: string; status: string; customer_id: string | null; expires_at: string | null; completed_at: string | null; created_by: string | null; created_at: string; signers: Array<Record<string, unknown>> } & Record<string, unknown>

/**
 * The ONE read of a company's signature requests, newest first, each with its signers: behind GET /api/signing/requests (the Forms
 * list at /signing) and Today's "Waiting for a signature" queue. `seeAll` = the caller has `contracts:view`; a sender without it
 * sees only their own (the caller decides `seeAll`; this never widens it). Always scoped to the one company.
 */
export async function listSigningRequests(
  admin: SupabaseClient,
  opts: { orgId: string; userId: string; seeAll: boolean; customerId?: string | null; opportunityId?: string | null; /** Only these requests. */ ids?: readonly string[]; limit?: number; /** Only forms still waiting (pending, link not expired), filtered BEFORE the page cap so old waiting forms are never pushed out by newer signed ones. */ waitingOnly?: boolean; now?: number }
): Promise<{ ok: true; limit: number; requests: ListedRequest[] } | { ok: false }> {
  const limit = Math.min(200, Math.max(1, opts.limit || 100))
  let q = admin.from('signature_requests').select('id, title, status, signing_order, page_count, customer_id, template_id, batch_id, expires_at, completed_at, created_by, created_at').eq('org_id', opts.orgId).order('created_at', { ascending: false }).limit(limit)
  if (opts.waitingOnly) q = q.eq('status', 'pending').or(`expires_at.is.null,expires_at.gte.${new Date(opts.now ?? Date.now()).toISOString()}`)
  if (opts.customerId) q = q.eq('customer_id', opts.customerId)
  if (opts.opportunityId) q = q.eq('opportunity_id', opts.opportunityId)
  if (opts.ids) q = q.in('id', [...opts.ids])
  if (!opts.seeAll) q = q.eq('created_by', opts.userId)
  const { data, error } = await q
  if (error) return { ok: false }
  const ids = (data ?? []).map((r: { id: string }) => r.id)
  const { data: signers, error: signersError } = ids.length
    ? await admin.from('signature_request_signers').select('id, request_id, role_label, name, status, order_index, is_company, signed_at').eq('org_id', opts.orgId).in('request_id', ids)
    : { data: [] as Array<Record<string, unknown>>, error: null }
  // Without its signers a signed form reads as unsigned: a failed read is a failed list.
  if (signersError) return { ok: false }
  const by = new Map<string, Array<Record<string, unknown>>>()
  for (const s of signers ?? []) { const k = String(s.request_id); by.set(k, [...(by.get(k) ?? []), s]) }
  return { ok: true, limit, requests: (data ?? []).map((r: { id: string }) => ({ ...r, signers: (by.get(r.id) ?? []).sort((a, b) => Number(a.order_index) - Number(b.order_index)) })) as ListedRequest[] }
}
