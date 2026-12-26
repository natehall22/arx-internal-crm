/**
 * The price check every sale agreement passes, sent for signature or uploaded signed (server only): the quote it comes from must not
 * be waiting for a price approval, and with the price lock on, a person who may not price freely must use that quote's own total.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { contractPriceMismatch, quotePriceBlock } from '@/lib/quote-pricing-db'
import { loadQuoteContext, priceForSelection } from '@/lib/quotes/load'
import { defaultSelectedIds } from '@/lib/quotes/pricing'
import { orgDb } from '@/lib/supabase/org-db'

export type AgreementPriceRefusal = { status: 409 | 503; error: string; code: 'price_check_unknown' | 'price_approval_needed' | 'price_amount_mismatch' }

/** A quote priced past the rep's limit cannot become an agreement until an owner approves it. */
export async function quotePriceRefusal(admin: SupabaseClient, orgId: string, proposalId: string): Promise<AgreementPriceRefusal | null> {
  const hold = await quotePriceBlock(admin, orgId, proposalId)
  return hold && { status: hold.status, error: hold.error, code: hold.status === 503 ? 'price_check_unknown' : 'price_approval_needed' }
}

/** The agreement's amount must be its quote's one-time total, or the stored financed total (price lock on, person not free to price). */
export async function agreementAmountRefusal(
  admin: SupabaseClient,
  orgId: string,
  actor: Parameters<typeof contractPriceMismatch>[2],
  input: { proposalId: string | null; projectCost: number }
): Promise<AgreementPriceRefusal | null> {
  const mismatch = await contractPriceMismatch(admin, orgId, actor, input, async (id) => {
    const ctx = await loadQuoteContext(admin, orgId, id)
    if (!ctx) return null
    const totals = [priceForSelection(ctx, defaultSelectedIds(ctx.lines)).totalCents]
    const { data: pr } = await orgDb(admin, orgId).from('proposals').select('financed_contract_total').eq('id', id).maybeSingle()
    const fin = Number((pr as { financed_contract_total?: number | string | null } | null)?.financed_contract_total)
    if (Number.isFinite(fin) && fin > 0) totals.push(Math.round(fin * 100))
    return totals
  })
  return mismatch && { status: mismatch.status, error: mismatch.error, code: mismatch.status === 503 ? 'price_check_unknown' : 'price_amount_mismatch' }
}
