export type SendFormCustomer = { customerId?: string | null; opportunityId?: string | null; name?: string | null; email?: string | null; jobId?: string | null; /** What the document starts out titled. */ title?: string | null; /** The approved quote this form is the agreement for. */ quoteId?: string | null }

/** The /signing/new link for a customer's deal, with the signer prefilled (and a saved form picked when given). */
export function sendFormHref(c: SendFormCustomer, templateId?: string): string {
  return `/signing/new?${new URLSearchParams({
    ...(templateId ? { template: templateId } : {}),
    ...(c.customerId ? { customerId: c.customerId } : {}),
    ...(c.opportunityId ? { opportunityId: c.opportunityId } : {}),
    ...(c.name ? { name: c.name } : {}),
    ...(c.email ? { email: c.email } : {}),
    ...(c.jobId ? { jobId: c.jobId } : {}),
    ...(c.title ? { title: c.title } : {}),
    ...(c.quoteId ? { quoteId: c.quoteId } : {}),
  }).toString()}`
}
