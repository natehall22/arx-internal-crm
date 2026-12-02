export type SendFormCustomer = { customerId: string; opportunityId: string; name?: string | null; email?: string | null }

/** The /signing/new link for a customer's deal, with the signer prefilled (and a saved form picked when given). */
export function sendFormHref(c: SendFormCustomer, templateId?: string): string {
  return `/signing/new?${new URLSearchParams({
    ...(templateId ? { template: templateId } : {}),
    customerId: c.customerId,
    opportunityId: c.opportunityId,
    ...(c.name ? { name: c.name } : {}),
    ...(c.email ? { email: c.email } : {}),
  }).toString()}`
}
