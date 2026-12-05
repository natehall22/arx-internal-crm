/** @jest-environment node */
/**
 * Move from Jobber, lawn-company additions (2026-12-04): Jobber's visit-frequency column, crews from "Visits assigned to",
 * price basis from billing type + billing frequency, visit history kept as the last-visit date, client notes, the pilot,
 * the file-side reconciliation totals, autopay flags and card numbers never imported.
 */
import { parseCsv } from '@/lib/csv'
import { defaultMapping, detectFileKind, fieldForHeader, resolveMapping } from '@/lib/jobber-import/columns'
import { addressesOf, buildPlan, PILOT_CLIENTS, readJobberFiles, type ExistingSnapshot, type ImportOptions, type RunFile } from '@/lib/jobber-import/plan'
import { frequencyFromColumn, inferSchedule } from '@/lib/jobber-import/schedule'
import { autopayFlag, looksLikeCardNumber } from '@/lib/jobber-import/values'

const csv = (id: string, text: string, kind?: RunFile['kind']): RunFile => {
  const rows = parseCsv(text)
  return { id, name: `${id}.csv`, kind: kind ?? detectFileKind(rows[0])!, headers: rows[0], rows: rows.slice(1) }
}
const keys = (addrs: string[]) => new Map(addrs.map((a) => [a, a.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()]))
const EMPTY: ExistingSnapshot = {
  customers: [],
  properties: [],
  fieldDefs: [],
  priceItems: [],
  plans: [],
  invoices: [],
  trades: [{ slug: 'lawn', label: 'Lawn care' }],
  crews: [
    { id: 'crew-a', name: 'Crew A' },
    { id: 'crew-b', name: 'Mike Jones' },
  ],
}
const OPTS: ImportOptions = { dateOrder: 'mdy', trade: 'lawn', skipArchived: false, today: '2026-12-04' }
function plan(files: RunFile[], existing = EMPTY, opts = OPTS) {
  const read = readJobberFiles(files, {}, opts)
  return buildPlan(read, existing, keys(addressesOf(read)), opts)
}

const CLIENTS = 'J-ID,Display Name,E-mails,Service Street 1,Service City,Service State,Service Zip code,Notes,Automatic payments\n'
const client = (n: number, extra = ',') => `${n}_1,Client ${n},c${n}@x.com,${n} Elm St,Panacea,FL,32346${extra.startsWith(',') ? extra : `,${extra}`}\n`
const RECUR =
  'Job #,Job title,Client name,Client email,Service street,Service city,Billing type,Billing frequency,Visits assigned to,Line items,Total ($),Schedule start date,Schedule end date,Visit frequency\n'

describe('columns: Jobber spellings for the new fields', () => {
  it.each([
    ['Visit frequency', 'frequency'],
    ['How often visits are scheduled', 'frequency'],
    ['Repeats', 'frequency'],
    ['Visit Schedule', 'frequency'],
    ['Billing frequency', 'billing_frequency'],
    ['Invoicing schedule', 'billing_frequency'],
    ['Visits assigned to', 'assigned'],
    ['Automatic payments', 'autopay'],
    ['Card on file', 'autopay'],
  ])('recurring "%s" → %s', (h, key) => {
    expect(fieldForHeader('recurring_jobs', h)).toBe(key)
  })
  it('clients: Notes and Payment method on file are read', () => {
    expect(fieldForHeader('clients', 'Notes')).toBe('note')
    expect(fieldForHeader('clients', 'Payment method on file')).toBe('autopay')
  })
  it('a card / bank number column is never brought over and cannot be mapped', () => {
    const m = defaultMapping('clients', ['Display Name', 'Credit card number', 'Bank account #'])
    expect(m.slice(1).map((x) => [x.target, x.sensitive])).toEqual([
      ['ignore', true],
      ['ignore', true],
    ])
    const r = resolveMapping('clients', ['Display Name', 'Credit card number'], { 'Credit card number': 'custom:customer' })
    expect(r[1].target).toBe('ignore')
  })
  it('autopay cells keep only yes/no', () => {
    expect(autopayFlag('Yes')).toBe(true)
    expect(autopayFlag('Visa ending 4242')).toBe(true)
    expect(autopayFlag('None')).toBe(false)
    expect(autopayFlag('')).toBeNull()
  })
  it('card numbers are recognised; phones and gate codes are not', () => {
    expect(looksLikeCardNumber('4242 4242 4242 4242')).toBe(true)
    expect(looksLikeCardNumber('card 4111-1111-1111-1111 exp 12/27')).toBe(true)
    expect(looksLikeCardNumber('8505550101 8505550199')).toBe(false)
    expect(looksLikeCardNumber('Gate 4421, call 8505550101')).toBe(false)
  })
})

describe('card data never stored', () => {
  it('upload empties card / bank columns and card-looking cells before the file is saved', () => {
    const { scrubCardData } = jest.requireActual('@/lib/jobber-import/db') as typeof import('@/lib/jobber-import/db')
    const body = [
      ['Ann', '4242424242424242', 'Gate 12'],
      ['Bob', '', 'card 4111 1111 1111 1111'],
    ]
    expect(scrubCardData(['Display Name', 'Credit card number', 'Notes'], body)).toBe(2)
    expect(body).toEqual([
      ['Ann', '', 'Gate 12'],
      ['Bob', '', ''],
    ])
  })
})

describe('visit frequency column', () => {
  it.each([
    ['Weekly', 'weekly', null],
    ['Every 2 weeks', 'every_2_weeks', null],
    ['Biweekly on Fridays', 'every_2_weeks', 5],
    ['Every week on Monday', 'weekly', 1],
    ['Monthly on the 1st', 'monthly', null],
    ['Every 4 weeks on Tuesday', 'every_4_weeks', 2],
    ['Every 3 months', 'quarterly', null],
    ['Yearly', 'yearly', null],
  ])('%s', (text, frequency, weekday) => {
    expect(frequencyFromColumn(text)).toEqual({ frequency, weekday })
  })
  it.each(['Every 3 weeks', 'Weekly on Mondays and Thursdays', 'Twice a month', 'Daily', 'Custom schedule', ''])('not a plan setting: %s', (t) => {
    expect(frequencyFromColumn(t)).toBeNull()
  })
  it('the column wins over visits; the months still come from the visits', () => {
    // Weekly Apr–May, every 2 weeks Oct by the visit gaps; Jobber says "Weekly" → weekly in both runs, months kept.
    const dates = ['2025-04-01', '2025-04-08', '2025-04-15', '2025-04-22', '2025-04-29', '2025-05-06', '2025-10-07', '2025-10-21']
    const s = inferSchedule({ visitDates: dates, words: '', startDate: null, column: 'Weekly' })
    expect(s.source).toBe('column')
    expect(s.seasons).toEqual([
      { from: '04-01', to: '05-31', frequency: 'weekly' },
      { from: '10-01', to: '10-31', frequency: 'weekly' },
    ])
  })
  it('an unreadable column falls back to the guess and says so', () => {
    const s = inferSchedule({ visitDates: [], words: 'Bi-weekly mowing', startDate: null, column: 'Every 3 weeks' })
    expect(s.source).toBe('words')
    expect(s.notes[0]).toMatch(/Every 3 weeks/)
  })
})

describe('plans: schedule source, crews, price basis, visit history', () => {
  const files = [
    csv('clients', CLIENTS + client(1) + client(2) + client(3) + client(4) + client(5)),
    csv(
      'recurring',
      RECUR +
        '11,Mowing,Client 1,c1@x.com,1 Elm St,Panacea,Per visit,After each visit,Crew A,"Mow (1, $45.00)",$900.00,04/01/2025,,Weekly on Tuesdays\n' +
        '12,Mowing,Client 2,c2@x.com,2 Elm St,Panacea,Fixed price,Monthly on the last day of the month,"Bob Smith, Mike Jones","Lawn care (1, $160.00)",$1920.00,04/01/2025,,Every 2 weeks\n' +
        '13,Mowing,Client 3,c3@x.com,3 Elm St,Panacea,Fixed price,,crew a,"Lawn care (1, $160.00)",$1920.00,04/01/2025,,\n' +
        '14,Mulch,Client 4,c4@x.com,4 Elm St,Panacea,Fixed price,Yearly,"Crew A, Mike Jones","Mulch (1, $600.00)",$600.00,04/01/2025,,Yearly\n' +
        '15,Mowing,Client 5,c5@x.com,5 Elm St,Panacea,,,,"Mow (1, $40.00)",$40.00,04/01/2025,,Weekly\n',
      'recurring_jobs'
    ),
    csv(
      'visits',
      'Job #,Date,Visit title,Client name,Visit completed,Assigned to\n' +
        '13,04/01/2025,Mowing,Client 3,Yes,Crew A\n13,04/15/2025,Mowing,Client 3,Yes,Crew A\n13,04/29/2025,Mowing,Client 3,No,Crew A\n',
      'visits'
    ),
  ]
  const { items, summary } = plan(files)
  const p = (n: number) => items.find((i) => i.source_id === `job:${n}`)!.payload as Record<string, any>

  it('Check says which plans used Jobber’s column and which were guessed', () => {
    expect(summary.plans.bySource).toEqual({ column: 4, visits: 1, words: 0, default: 0 })
    expect(summary.plans.guessed).toEqual([{ label: 'Job #13 · Mowing', how: 'visits' }])
    expect(p(11)).toMatchObject({ schedule_source: 'column', preferred_weekday: 2, seasons: [{ from: '01-01', to: '12-31', frequency: 'weekly' }] })
  })
  it('crew: exactly one of your crews (any case/spacing) is set; anything else is listed', () => {
    expect(p(11).default_sub_id).toBe('crew-a')
    expect(p(13).default_sub_id).toBe('crew-a')
    expect(p(12).default_sub_id).toBeNull()
    expect(p(12).crew_unmatched).toEqual(['Bob Smith'])
    expect(p(14).default_sub_id).toBeNull() // two of your crews named → a person picks
    expect(summary.plans.crewMatched).toBe(2)
    expect(summary.plans.crewUnmatched!.map((c) => c.label)).toEqual(['Job #12 · Mowing', 'Job #14 · Mulch'])
  })
  it('price: per visit, fixed monthly, fixed yearly; unclear stays blank and is listed first', () => {
    expect(p(11)).toMatchObject({ price: 45, billing_basis: 'per_visit' })
    expect(p(12)).toMatchObject({ price: 160, billing_basis: 'per_month' })
    expect(p(14)).toMatchObject({ price: 600, billing_basis: 'per_year' })
    expect(p(13).price).toBeNull() // fixed price with no billing frequency
    expect(p(15).price).toBeNull() // no billing type at all
    expect(p(13).review[0]).toMatch(/^No price/)
    expect(summary.plans.priceBlank).toBe(2)
  })
  it('visit history: no visit rows, the last completed visit is kept (plan review + From Jobber history)', () => {
    expect(p(13).last_visit).toBe('2025-04-15')
    expect(p(13).review.join(' ')).toMatch(/Last visit in Jobber: 2025-04-15 \(2 done\)/)
    const h = items.find((i) => i.source_id === 'visits:13')!
    expect(h).toMatchObject({ kind: 'history', action: 'create' })
    expect(h.payload).toMatchObject({ type: 'visits', dates: { last_visit: '2025-04-15', first_visit: '2025-04-01' } })
    expect(summary.plans.visitHistory).toEqual({ jobs: 1, visits: 2 })
    expect(items.some((i) => (i.kind as string) === 'visit')).toBe(false)
  })
})

describe('clients: notes, autopay, card numbers', () => {
  const files = [
    csv('clients', CLIENTS + client(1, ',Dog in yard; use side gate,Yes') + client(2, ',Card 4242 4242 4242 4242,No') + client(3)),
    csv('recurring', RECUR + '21,Mowing,Client 3,c3@x.com,3 Elm St,Panacea,Per visit,,,"Mow (1, $45.00)",$45.00,04/01/2025,,Weekly\n', 'recurring_jobs'),
  ]
  // Client 3 pays automatically according to the recurring export's own column.
  files[1] = csv('recurring', RECUR.replace('Visit frequency\n', 'Visit frequency,Autopay\n') + '21,Mowing,Client 3,c3@x.com,3 Elm St,Panacea,Per visit,,,"Mow (1, $45.00)",$45.00,04/01/2025,,Weekly,Yes\n', 'recurring_jobs')
  const { items, summary } = plan(files)
  const cust = (n: number) => items.find((i) => i.kind === 'customer' && i.source_id === String(n))!
  it('Jobber’s client notes become the “Notes from Jobber” field (no deal → no thread)', () => {
    expect((cust(1).payload.custom_fields as Record<string, unknown>)['customer:notes from jobber']).toBe('Notes: Dog in yard; use side gate')
  })
  it('a note that holds a card number is left out and listed', () => {
    expect((cust(2).payload.custom_fields as Record<string, unknown>)['customer:notes from jobber']).toBeUndefined()
    expect(JSON.stringify(cust(2).payload)).not.toMatch(/4242/)
    expect(summary.problems.some((p) => /card number/.test(p.message))).toBe(true)
  })
  it('autopay: from the clients file or the recurring export; only a flag', () => {
    expect(cust(1).payload.autopay).toBe(true)
    expect(cust(2).payload.autopay).toBeUndefined()
    expect(cust(3).payload.autopay).toBe(true)
    expect(summary.autopay).toBe(2)
  })
})

describe('pilot', () => {
  const n = PILOT_CLIENTS + 5
  const clientRows = Array.from({ length: n }, (_, i) => client(i + 1)).join('')
  const inv =
    'Invoice #,Client name,Client email,Status,Total ($),Balance ($)\n' +
    Array.from({ length: n }, (_, i) => `${900 + i},Client ${i + 1},c${i + 1}@x.com,Awaiting Payment,$100.00,$100.00\n`).join('') +
    '999,Nobody Listed,nobody@x.com,Awaiting Payment,$50.00,$50.00\n'
  const files = [csv('clients', CLIENTS + clientRows), csv('invoices', inv, 'invoices')]

  it(`brings over the first ${PILOT_CLIENTS} clients and their invoices, quietly leaving the rest`, () => {
    const { items, summary } = plan(files, EMPTY, { ...OPTS, pilot: true })
    const customers = items.filter((i) => i.kind === 'customer')
    expect(customers.filter((i) => i.action === 'create')).toHaveLength(PILOT_CLIENTS)
    expect(customers.filter((i) => i.action === 'skip')).toHaveLength(5)
    expect(items.filter((i) => i.kind === 'invoice' && i.action === 'create')).toHaveLength(PILOT_CLIENTS)
    expect(items.filter((i) => i.action === 'skip').every((i) => i.problems.length === 0)).toBe(true)
    expect(summary.pilot).toEqual({ clients: PILOT_CLIENTS, leftOut: 5 })
    expect(summary.problemCount.errors).toBe(0)
  })
  it('file totals count the whole files either way (reconciliation)', () => {
    const { summary } = plan(files, EMPTY, { ...OPTS, pilot: true })
    expect(summary.fileTotals).toEqual({ clients: n, properties: n, plans: 0, invoices: n + 1, openInvoices: n + 1, openBalanceCents: n * 10000 + 5000 })
  })
})
