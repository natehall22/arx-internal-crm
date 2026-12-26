import { PRODUCT_NAME } from '@/lib/product'

export const LEDE = `${PRODUCT_NAME} keeps your leads, quotes, schedule and money on one customer file, for the office, the field and the owner.`
/**
 * Headline, broken where it reads best. The other two offered to the owner: "Run the whole company from one customer file."
 * and "Know where every job stands."
 */
export const HEADLINE_LINES = ['Every job,', 'from first call', 'to final invoice.'] as const

export const TRADES = [
  { name: 'Roofing', body: 'Door knocking, inspections, insurance claims, roof measuring and pricing by the square.' },
  { name: 'Lawn & landscape', body: 'Recurring visits, yard measuring, hourly billing and quotes your customer approves online.' },
  { name: 'Exterior cleaning', body: 'One-off and repeat jobs, service plans and quotes your customer approves online.' },
  { name: 'Home building', body: 'Projects with many trades and subcontractors, lots and developments, and combined invoices.' },
] as const

export const REASONS = [
  { title: 'Know what a job really costs', body: 'What you sold is checked against materials, labor and subs, so pricing stops being a gut feeling.' },
  { title: 'Nothing lives in one person’s head', body: 'Follow-ups, photos, contracts and the handoff to the crew sit on the job.' },
  { title: 'Sell more without burying the office', body: 'Sales and crews work from the same file, so booked work shows up on the schedule.' },
] as const

export const SETUP = [
  { title: 'Custom setup', body: 'Shaped around your team, your paperwork and your handoffs before day one.' },
  { title: 'Custom development', body: 'If your company needs a workflow or report that doesn’t exist yet, we build it.' },
  { title: 'Business coaching', body: 'Optional help with costs, sales habits and cleaner operations.' },
] as const
