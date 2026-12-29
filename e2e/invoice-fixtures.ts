/** Made-up invoices for the invoice paper (dev harness, phone + print checks, unit tests). No real customer, bank or company. */
import { paperColorOf } from '../lib/company-look'
import type { BatchDocument } from '../lib/invoice-batch'
import { hidesLinePrices, withoutLinePrices } from '../lib/invoice-line-prices'
import type { InvoiceDocument } from '../lib/invoice-document'
import { computeSalesTax, invoiceTaxRows } from '../lib/sales-tax'
import type { JobInvoice, JobInvoiceItem } from '../lib/types/invoices'

const svg = (w: number, h: number, body: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="Helvetica, Arial, sans-serif">${body}</svg>`)}`

type Face = { company: InvoiceDocument['company']; logoHref: string | null; color: string }
export const FACES = {
  roofing: {
    company: { legalName: 'Crestline Roofing & Exteriors, LLC', address: '240 Foundry Street, Suite B, Concord, NC 28025', phone: '(704) 555-0148', email: 'billing@crestline.test' },
    logoHref: svg(300, 84, '<g transform="translate(-8 -12)"><path d="M8 74 58 22l50 52H88L58 43 28 74z" fill="#b08d3c"/><path d="M36 80h44v8H36z" fill="#55585c"/><text x="122" y="54" font-size="30" font-weight="700" fill="#3d4043">CRESTLINE</text><text x="123" y="80" font-size="13" letter-spacing="0.9" fill="#8a6c26">ROOFING &amp; EXTERIORS</text></g>'),
    color: '#b08d3c',
  },
  // A very wide logo and a green brand.
  lawn: {
    company: { legalName: 'Fairway Green Lawn Care, Inc.', address: '18 Orchard Park Road, Sarasota, FL 34232', phone: '(941) 555-0163', email: 'office@fairwaygreen.test' },
    logoHref: svg(560, 72, '<g transform="translate(-8 -9)"><circle cx="44" cy="45" r="36" fill="#2f7d46"/><path d="M44 68c0-22 6-34 20-40-2 16-8 24-20 28-10-4-15-11-17-24 11 5 17 16 17 36z" fill="#fff"/><text x="96" y="58" font-size="40" font-weight="700" textLength="468" fill="#1f5631">Fairway Green Lawn Care</text></g>'),
    color: '#2f7d46',
  },
  // No logo and no color picked.
  plain: { company: { legalName: 'Northgate Homes', address: '5 Mill Race Court\nHuntersville, NC 28078', phone: '(704) 555-0177', email: 'office@northgate.test' }, logoHref: null, color: paperColorOf({}) },
  // A logo that is its own dark block, and a navy brand.
  dark: {
    company: { legalName: 'Harbor & Vine Builders', address: '900 Quay Street, Wilmington, NC 28401', phone: '(910) 555-0121', email: 'accounts@harborvine.test' },
    logoHref: svg(260, 110, '<rect width="260" height="110" fill="#14233c"/><text x="130" y="55" text-anchor="middle" font-size="30" font-weight="700" fill="#fff">HARBOR &amp; VINE</text><text x="130" y="82" text-anchor="middle" font-size="15" letter-spacing="5" fill="#d8bd7a">BUILDERS</text>'),
    color: '#14233c',
  },
} satisfies Record<string, Face>

type Line = [description: string, qty: number, unitCents: number, extra?: Partial<JobInvoiceItem>]
const TERMS = 'Payment is due within 30 days of the invoice date. Workmanship is covered for 10 years from the day the job was finished.\nThank you for letting us work on your home.'

function make(face: Face, lines: Line[], o: { number: string; issued?: string; due?: string | null; status?: JobInvoice['status']; po?: string; /** Percent, on the lines marked taxable. */ tax?: number; applied?: number | 'all'; paidOn?: string; note?: string; billTo?: InvoiceDocument['billTo'] }): InvoiceDocument {
  const items = lines.map(([description, qty, unit, extra], i) => ({ id: `i${i}`, invoice_id: 'inv', description, qty, unit_price_cents: unit, line_total_cents: Math.round(qty * unit), sort_order: i, ...extra }) as JobInvoiceItem)
  const subtotal = items.reduce((s, i) => s + i.line_total_cents, 0)
  const tax = computeSalesTax({ lines: items.map((i) => ({ amountCents: i.line_total_cents, taxable: i.taxable === true })), rates: o.tax ? [{ name: 'Sales tax', percent: o.tax }] : [] })
  const total = subtotal + tax.taxCents
  const applied = o.applied === 'all' ? total : (o.applied ?? 0)
  const saved = { tax_lines: tax.taxLines, taxable_subtotal_cents: tax.taxableCents, tax_cents: tax.taxCents, subtotal_cents: subtotal }
  return {
    invoice: { id: 'inv', invoice_number: o.number, status: o.status ?? 'sent', issued_at: o.issued === '' ? null : o.issued ?? '2026-12-15', due_at: o.due === undefined ? '2027-01-14' : o.due, ...saved, total_cents: total, customer_po: o.po ?? null, public_note: o.note ?? null, notes: null, internal_note: null } as JobInvoice,
    items, appliedCents: applied, balanceCents: total - applied, isPaid: total - applied <= 0,
    paidOn: o.paidOn ?? null,
    taxRows: invoiceTaxRows(saved, items),
    company: face.company,
    billTo: o.billTo ?? HOMEOWNER,
  }
}

const HOMEOWNER = { name: 'Marian and Joel Prescott', address: '1127 Kestrel Hollow Drive, Harrisburg, NC 28075', email: 'm.prescott@mail.test', phone: '7045550182', isLinked: true }
/** As `billToOutside` (lib/invoice-document.ts) writes it; that file cannot load in a browser. */
const BANK = { name: 'Piedmont Community Bank', address: '', email: 'draws@piedmontcommunity.test', phone: '7045550190', isLinked: true, reference: ['Attn: Dana Whitlock', 'Loan 40-118822', `Client: ${HOMEOWNER.name}`, `House: ${HOMEOWNER.address}`] }
const LAWN_CUSTOMER = { name: 'Theodora Blanchard', address: '36 Palm Lantern Way, Osprey, FL 34229', email: 'theodora@mail.test', phone: '9415550139', isLinked: true }

const TAXED = { taxable: true }
const ROOF: Line[] = [
  ['Roof replacement: architectural shingles, 31 squares\nTear off, synthetic underlayment, drip edge, ridge vent and cleanup', 1, 1642000],
  ['Change order 1: replace rotted decking', 7, 9500, TAXED],
  ['Seamless gutters, 6 inch, white', 164, 1150, TAXED],
  ['Chimney flashing and counter flashing', 1, 48500, TAXED],
]
const CLAIM: Line[] = ['Remove laminated shingles', 'Laminated shingles, no felt', 'Synthetic underlayment', 'Ice and water shield, valleys', 'Drip edge, painted', 'Starter course', 'Hip and ridge cap, laminated', 'Ridge vent, shingle over', 'Pipe jack flashing, lead', 'Step flashing', 'Chimney flashing, average', 'Valley metal, W style', 'Detach and reset satellite dish', 'Steep roof charge, 7/12 to 9/12', 'High roof charge, 2 stories'].flatMap((d, i): Line[] => [
  [`${d}: main house`, 12 + i * 3, 1875 + i * 640],
  ...(i % 2 ? [] : [[`${d}: detached garage, where the slope meets the back wall and the old skylight opening was closed in`, 4 + i, 1875 + i * 640] as Line]),
])

/** Every state the paper has, as billed: with each line's price. `f` = whose paper. The insurance carrier's copy looks like this. */
export const BILLED: Record<string, { f: keyof typeof FACES; doc: InvoiceDocument }> = {
  open: { f: 'roofing', doc: make(FACES.roofing, ROOF, { number: 'INV-26-0142', po: '4471', applied: 500000, tax: 7, note: TERMS }) },
  paid: { f: 'roofing', doc: make(FACES.roofing, ROOF, { number: 'INV-26-0142', status: 'paid', applied: 'all', paidOn: '2027-01-08', tax: 7, note: TERMS }) },
  long: { f: 'roofing', doc: make(FACES.roofing, CLAIM, { number: 'INV-26-0158', applied: 1250000, note: TERMS }) },
  draw: { f: 'roofing', doc: make(FACES.roofing, [['Draw 3 Dry-in ($95,000.00 less $9,500.00 held)', 1, 8550000]], { number: 'INV-26-0163', issued: '2026-12-29', due: '2026-12-29', billTo: BANK }) },
  draft: { f: 'roofing', doc: make(FACES.roofing, ROOF, { number: 'INV-26-0171', issued: '', due: null, status: 'draft', tax: 7, note: TERMS }) },
  // A job billed by the hour: every price shows.
  hourly: { f: 'roofing', doc: make(FACES.roofing, [
    ['Repair crew, storm damage on the rear slope', 14.5, 8500, { unit: 'hour', service_date: '2026-12-08' }], ['Repair crew, ridge and flashing', 9, 8500, { unit: 'hour', service_date: '2026-12-09' }],
    ['Shingles, underlayment and flashing', 1, 64200, TAXED], ['Dump trailer', 1, 18000],
  ], { number: 'INV-26-0149', tax: 7 }) },
  // A fixed price with one hourly extra: only the extra names its price.
  extra: { f: 'roofing', doc: make(FACES.roofing, [...ROOF, ['Extra: repair crew, porch ceiling', 6.5, 8500, { unit: 'hour', service_date: '2026-12-10' }]], { number: 'INV-26-0151', tax: 7 }) },
  discount: { f: 'roofing', doc: make(FACES.roofing, [...ROOF, ['Neighbor discount', 1, -50000]], { number: 'INV-26-0150' }) },
  void: { f: 'plain', doc: make(FACES.plain, ROOF, { number: 'INV-26-0120', status: 'void' }) },
  'lawn-open': { f: 'lawn', doc: make(FACES.lawn, [
    ['Lawn mowing, edging and blowing', 1, 6500, { service_date: '2026-12-02' }], ['Lawn mowing, edging and blowing', 1, 6500, { service_date: '2026-12-09' }], ['Lawn mowing, edging and blowing', 1, 6500, { service_date: '2026-12-16' }],
    ['Landscape crew, hedge and palm trimming', 5.5, 6800, { unit: 'hour', service_date: '2026-12-11' }], ['Pine bark mulch, installed', 8, 8900, TAXED],
  ], { number: 'INV-26-0877', issued: '2026-12-31', due: '2027-01-15', tax: 7, billTo: LAWN_CUSTOMER }) },
  'lawn-paid': { f: 'lawn', doc: make(FACES.lawn, [['Lawn mowing, edging and blowing', 4, 6500], ['Fertilizer and weed control', 1, 11500]], { number: 'INV-26-0841', issued: '2026-11-30', due: '2026-12-15', status: 'paid', applied: 'all', paidOn: '2026-12-11', billTo: LAWN_CUSTOMER }) },
  nologo: { f: 'plain', doc: make(FACES.plain, ROOF, { number: 'INV-26-0121', due: null }) },
  darklogo: { f: 'dark', doc: make(FACES.dark, [['Framing package, Lot 12', 1, 145000000]], { number: 'INV-26-0201', po: 'PO-2026-LOT12-FRAMING-REV-3', issued: '2026-12-15' }) },
}

/** The same as a customer gets them from a company with no settings of its own: the real rule decides. The lawn invoices have no job. */
export const INVOICES: typeof BILLED = Object.fromEntries(Object.entries(BILLED).map(([k, s]) => [k, { ...s, doc: hidesLinePrices({ settings: {}, jobId: s.f === 'lawn' ? null : 'job', billingMode: k === 'hourly' ? 'time_materials' : null }) ? withoutLinePrices(s.doc) : s.doc }]))

/** A master invoice: seven houses of one development. */
export const MASTER: BatchDocument = {
  batch: { id: 'b', number: 'M-26-014', sentAt: '2026-12-16T02:30:00Z', sentToEmail: null, publicNote: null, createdAt: '2026-12-15T15:00:00Z' },
  lines: [11, 12, 14, 15, 18, 21, 22].map((lot, i) => ({ invoiceId: `m${i}`, invoiceNumber: `INV-26-03${10 + i}`, jobId: `j${i}`, jobNumber: `26-04${10 + i}`, address: `${200 + lot * 4} Heron Bend Lane, Bradenton, FL 34212`, lot: String(lot), community: 'Heron Bend', customerPo: `HB-${7100 + lot}`, amountCents: 184500 + i * 2250, paidCents: i < 2 ? 100000 : 0 })),
  totalCents: 1338750, paidCents: 200000, balanceCents: 1138750, development: 'Heron Bend', taxCents: 87582, dueAt: '2027-01-15', issued: true,
  billTo: { name: 'Larkspur Homes', email: 'ap@larkspur.test' }, company: FACES.lawn.company,
}
