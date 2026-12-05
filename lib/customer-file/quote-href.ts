import type { FileContext } from '@/lib/customer-file/load'
import { quoteBuilderHref } from '@/lib/quotes/package-quote'

/**
 * May this viewer start a quote (prices = money)? THE rule (Customer File links and GET /api/quote-packages). Field roles are refused
 * FIRST (CLAUDE.md: field roles never see production or money; the deny runs before any grant), then: the Sales tab, not
 * pricing-barred, not setter-like.
 */
export function mayQuote(tabs: readonly string[], viewer: { pricingBarred: boolean; setterLike: boolean; fieldRoleLike?: boolean }): boolean {
  if (viewer.fieldRoleLike) return false
  return tabs.includes('sales') && !viewer.pricingBarred && !viewer.setterLike
}

/** The "build a quote for this deal" link, or null when the viewer may not quote. ONE builder for the Quick actions box and the header's More menu. */
export function quoteHrefFor(ctx: Pick<FileContext, 'tabs' | 'viewer' | 'deal' | 'customer'>): string | null {
  return mayQuote(ctx.tabs, ctx.viewer) ? quoteBuilderHref({ opportunityId: ctx.deal.id, customerName: ctx.customer.name, customerAddress: ctx.deal.address_text }) : null
}
