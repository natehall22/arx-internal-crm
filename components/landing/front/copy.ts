import { PRODUCT_NAME } from '@/lib/product'

export const LEDE = `${PRODUCT_NAME} keeps your leads, quotes, schedule and money on one customer file, for the office, the field and the owner.`
/**
 * Headline, broken where it reads best. The other two offered to the owner: "Run the whole company from one customer file."
 * and "Know where every job stands."
 */
export const HEADLINE_LINES = ['Every job,', 'from first call', 'to final invoice.'] as const

/**
 * THE one made-up job every sample on the page shows. Measurements are the 3D house's own (house-scene-three: 12 x 8 m walls,
 * 0.45 m eaves, 8/12 hip roof = 14.9 squares, 13 ft ridge, 91 ft of hips). The moment shown is Thursday, Mar 11, 2027:
 * signed Fri Mar 5 with a deposit, install booked Tue Mar 16, materials not ordered yet.
 */
export const JOB = {
  name: 'Karen Whitfield',
  street: '418 Alder Ridge Drive',
  phone: '(704) 555-0142',
  number: 'Job 27-0018',
  price: '$9,850',
  deposit: '$3,000',
  balance: '$6,850',
  squares: '14.9',
  ridge: '13 ft',
  hips: '91 ft',
  pitch: '8/12',
  install: 'Mar 16',
  installDay: 'Tuesday, Mar 16',
} as const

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
  { title: 'Custom development', body: 'A workflow or report we don’t have yet is scoped with you first.' },
  { title: 'Business coaching', body: 'Optional help with costs, sales habits and cleaner operations.' },
] as const
