import type { FileContext } from '@/lib/customer-file/load'

/** The "build a quote for this deal" link, or null when the viewer may not quote. ONE builder for the Quick actions box and the header's More menu. */
export function quoteHrefFor(ctx: Pick<FileContext, 'tabs' | 'viewer' | 'deal' | 'customer'>): string | null {
  const canQuote = ctx.tabs.includes('sales') && !ctx.viewer.pricingBarred && !ctx.viewer.setterLike
  return canQuote ? `/proposals/builder?opportunity_id=${ctx.deal.id}&customer_name=${encodeURIComponent(ctx.customer.name || '')}&customer_address=${encodeURIComponent(ctx.deal.address_text || '')}` : null
}
