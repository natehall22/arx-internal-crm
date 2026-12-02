/**
 * Who a new quote is for, from its deal: THE rule the proposal builder screen prefills with and the roof measure draft quote
 * (/api/ai/generate-estimate) saves with. Pure and client-safe. Order: the lead's homeowner name, the lead's first + last name,
 * the deal's contact name, the customer's name, then whatever the page was handed.
 */
type Row = Record<string, unknown> | null | undefined

const one = (v: unknown): Row => (Array.isArray(v) ? (v[0] as Row) : (v as Row)) ?? null
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

export type QuoteCustomer = { customer_name: string; customer_email: string; customer_phone: string; customer_address: string }

export function quoteCustomerFromOpportunity(
  opp: Record<string, unknown>,
  fallback: { name?: string | null; address?: string | null } = {}
): QuoteCustomer {
  const lead = one(opp.leads)
  const customer = one(opp.customers)
  const nameFromParts = [lead?.first_name, lead?.last_name].filter(Boolean).join(' ').trim()
  return {
    customer_name: text(lead?.homeowner_name) || nameFromParts || text(opp.contact_name) || text(customer?.name) || fallback.name || '',
    customer_email: String(lead?.email || opp.contact_email || customer?.email || ''),
    customer_phone: String(lead?.phone || opp.contact_phone || customer?.phone || ''),
    customer_address: String(opp.address_text || lead?.address_text || customer?.address_text || fallback.address || ''),
  }
}
