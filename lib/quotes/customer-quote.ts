/**
 * THE door into a customer quote by its link token (server only): the `/q` page and every `/api/q/<token>/*` route open the quote
 * here, so the fence is one rule. A link is served only when it is live on this company's address (`resolvePublicQuoteLink`), the
 * customer quote pages are on (online quotes, or the door soft wash: `customerQuotePagesOn`), and — when only the door soft wash is
 * on — the quote IS a soft wash (`softWashOnlyQuotes`), so turning soft wash on never opens any other proposal to customers.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadOrgFeatures } from '@/lib/org-features'
import { loadApproval } from '@/lib/quotes/approve'
import { resolvePublicQuoteLink, type QuoteLinkRow } from '@/lib/quotes/links'
import { loadQuoteContext, quoteHold, type QuoteContext } from '@/lib/quotes/load'
import { customerQuotePagesOn, softWashOnlyQuotes } from '@/lib/soft-wash'

export async function openCustomerQuote(admin: SupabaseClient, token: unknown): Promise<{ link: QuoteLinkRow; ctx: QuoteContext; /** Set (and not approved): show and answer nothing but `QUOTE_HOLD_WORDS`. */ hold: ReturnType<typeof quoteHold> } | null> {
  const link = await resolvePublicQuoteLink(admin, token)
  if (!link) return null
  const features = await loadOrgFeatures(admin, link.org_id)
  if (!customerQuotePagesOn(features)) return null
  const ctx = await loadQuoteContext(admin, link.org_id, link.proposal_id)
  if (!ctx) return null
  if (softWashOnlyQuotes(features) && !ctx.softWash) return null
  const why = quoteHold(ctx)
  const hold = why && !(await loadApproval(admin, link.org_id, ctx.proposal.id)) ? why : null
  return { link, ctx, hold }
}
