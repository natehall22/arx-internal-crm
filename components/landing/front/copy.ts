/**
 * The front page's words and its sample data: one believable day per trade, the same people everywhere on the page.
 * Only what that company type really has (lib/industry-profiles.ts: its own words; lib/org-features.ts: its modules).
 * The moment shown is Thursday, Mar 11, 2027, mid-morning. Each sample job is sold and still needs a date (Tue, Mar 16).
 * Finished jobs (past due, reviews) never appear on today's work.
 */

import { CLAIM_STAGE_LABELS } from '@/lib/insurance-claims/rules'

export type TradeId = 'lawn' | 'cleaning' | 'service' | 'builder' | 'roofing'
/** A list line: words, value, and an optional small signal. */
export type Line = [string, string, ('good' | 'wait' | 'urgent')?]
/** A row of today's schedule, as the CRM's Today screen lists it. */
export type DayRow = [time: string, where: string, work: string, crew: string, pill: 'on_site' | 'scheduled' | 'done']
/** The piece of the CRM on the opening picture: today's schedule, with what matters first to that trade above it. */
export type Route = {
  title: string
  sub: string
  /** An urgent call, first and marked Emergency. */
  urgent?: { who: string; address: string; arrive: string; tech: string }
  /** Where the sample job's file stands (roofing: inspection and claim). */
  file?: Line[]
  rows: DayRow[]
  /** How many are on the schedule in all (more than listed = "N more on the schedule"). */
  total?: number
}
/** A numbered stop on the opening picture; `phone` = its label also shows on a phone, where there is room for two. */
export type Stop = { label: string; up?: boolean; phone?: boolean }
export type Row = { name: string; line: string }

export type Trade = {
  id: TradeId
  label: string
  /** Who this is for: the line above the headline. */
  who: string
  /** The headline, three short lines. */
  headline: [string, string, string]
  /** The one sentence under it. */
  say: string
  customer: string
  /** What they said on the first call. */
  asked: string
  number: string
  price: number
  deposit: number
  costs: [string, number][]
  visit: string
  quote: string
  signed: 'Approved' | 'Signed'
  done: string
  nextStep: string
  /** What this company calls the people it sends out. */
  worker: 'crew' | 'tech'
  route: Route
  /** The four stops on the opening picture, in order. */
  stops: [Stop, Stop, Stop, Stop]
  /** What the picture shows, for someone who cannot see it. */
  picture: string
  work: string
  /** Tuesday's Day view: a column per crew or tech, each card time, who, what. The sample job is the first card. */
  board: [string, [string, string, string][]][]
  rows: Row[]
  todayAnswer: string
  /** The records behind the two answers: who is out today, and who is past due. */
  today: Line[]
  due: [string, string, 'wait'][]
}

export const money = (n: number) => `$${n.toLocaleString('en-US')}`
export const balance = (t: { price: number; deposit: number }) => t.price - t.deposit
export const pastDue = (t: { due: [string, string, 'wait'][] }) => t.due.map(([who, what]) => `${who} ${what}`).join(' and ')
export const costLines = (t: Trade): Line[] => [
  ['Sold', money(t.price)],
  ...t.costs.map(([k, v]): Line => [k, money(v)]),
  ['Left before overhead', money(t.costs.reduce((n, [, c]) => n - c, t.price))],
]

const onlineQuotes: Row = { name: 'Quotes approved online', line: 'The customer opens a link and approves it.' }
const clockRow: Row = { name: 'Time clock and hourly billing', line: 'Hours clocked on a phone become invoice lines.' }
const portalRow: Row = { name: 'Customer portal', line: 'Customers see their own visits, quotes and invoices.' }

export const TRADES: Trade[] = [
  {
    id: 'lawn',
    label: 'Lawn and landscape',
    who: 'CRM for lawn and landscape companies',
    headline: ['Every property.', 'Every visit.', 'On schedule.'],
    say: 'Measure the yard, send the quote, and keep every mowing visit on the calendar.',
    customer: 'Mercer',
    asked: 'The front beds need new mulch.',
    number: 'Project 27-0018',
    price: 2480,
    deposit: 800,
    costs: [['Materials', 610], ['Labor', 720]],
    visit: 'Estimate visit',
    quote: 'Quote',
    signed: 'Approved',
    done: 'Done',
    nextStep: 'Schedule the work',
    worker: 'crew',
    work: 'Beds and mulch',
    route: {
      title: 'Today’s route',
      sub: 'Crew B · Thursday, Mar 11',
      rows: [['9:15 AM', '9 Fern Street', 'Weekly mowing', 'Crew B', 'on_site'], ['10:30 AM', '22 Cole Avenue', 'Bed cleanup', 'Crew B', 'scheduled']],
      total: 4,
    },
    stops: [{ label: 'Larkspur 8:00', phone: true }, { label: 'Fern 9:15', phone: true }, { label: 'Cole 10:30' }, { label: 'Birch 1:00', up: true }],
    picture: 'Four mowed properties joined by a gold route line with four stops',
    board: [
      ['Crew A', [['8:00 AM', 'Mercer', 'Beds and mulch'], ['1:00 PM', 'Diaz', 'Weekly mowing']]],
      ['Crew B', [['8:30 AM', 'Gray', 'Fertilizing'], ['11:00 AM', 'Nolan', 'Mowing']]],
      ['Crew C', [['10:00 AM', 'Kim', 'Cleanup'], ['1:00 PM', 'Hunt', 'Aeration']]],
    ],
    rows: [onlineQuotes, clockRow, portalRow],
    todayAnswer: 'Crew A is at Dunn, Crew B is on Fern Street, and Crew C starts at Vega at 1:00.',
    today: [['Crew A · Dunn', 'On site', 'good'], ['Crew B · Fern Street', 'On site', 'good'], ['Crew C · Vega', '1:00 PM']],
    due: [['Ortiz', '$1,150', 'wait'], ['Hale', '$420', 'wait']],
  },
  {
    id: 'cleaning',
    label: 'Exterior cleaning',
    who: 'CRM for exterior cleaning companies',
    headline: ['Every customer.', 'Every wash.', 'On repeat.'],
    say: 'Quote the wash, book the crew, and let repeat visits schedule themselves.',
    customer: 'Ellis',
    asked: 'Can you wash the house before April?',
    number: 'Job 27-0042',
    price: 640,
    deposit: 200,
    costs: [['Supplies', 45], ['Labor', 180]],
    visit: 'Estimate',
    quote: 'Quote',
    signed: 'Approved',
    done: 'Done',
    nextStep: 'Schedule the service',
    worker: 'crew',
    work: 'House wash',
    route: {
      title: 'Today’s washes',
      sub: 'Thursday, Mar 11 · Ellis repeats every 3 months',
      rows: [['9:00 AM', '15 Orchard Street', 'Windows', 'Crew B', 'on_site'], ['11:00 AM', 'Ellis · Harbor Court', '$180 a visit', 'Crew B', 'scheduled']],
      total: 3,
    },
    stops: [{ label: 'March', up: true, phone: true }, { label: 'June' }, { label: 'September', up: true, phone: true }, { label: 'December' }],
    picture: 'A house and driveway half washed, inside a gold loop with four visits a year',
    board: [
      ['Crew A', [['8:00 AM', 'Ellis', 'House wash'], ['1:00 PM', 'Diaz', 'Driveway']]],
      ['Crew B', [['8:30 AM', 'Gray', 'Windows'], ['11:00 AM', 'Nolan', 'House wash']]],
      ['Crew C', [['9:00 AM', 'Kim', 'Soft wash'], ['1:00 PM', 'Hunt', 'Gutters']]],
    ],
    rows: [onlineQuotes, { name: 'Door knocking map', line: 'A pin for every door your reps visit.' }],
    todayAnswer: 'Crew A is at Dunn, Crew B is on Orchard Street, and Crew C starts at Vega at 1:00.',
    today: [['Crew A · Dunn', 'On site', 'good'], ['Crew B · Orchard Street', 'On site', 'good'], ['Crew C · Vega', '1:00 PM']],
    due: [['Ortiz', '$385', 'wait'], ['Hale', '$210', 'wait']],
  },
  {
    id: 'service',
    label: 'Service trades',
    who: 'CRM for plumbing, HVAC and electrical companies',
    headline: ['Every call.', 'Every tech.', 'On time.'],
    say: 'Book the arrival window, send the tech, and flag the emergencies.',
    customer: 'Navarro',
    asked: 'No hot water this morning.',
    number: 'Job 27-0114',
    price: 1850,
    deposit: 500,
    costs: [['Parts', 780], ['Labor', 300]],
    visit: 'Estimate',
    quote: 'Quote',
    signed: 'Approved',
    done: 'Done',
    nextStep: 'Schedule the work',
    worker: 'tech',
    work: 'Water heater',
    route: {
      title: 'Today’s calls',
      sub: 'Thursday, Mar 11 · arrival windows',
      urgent: { who: 'Lopez · no heat', address: '31 Juniper Street', arrive: '10:00 AM – 12:00 PM', tech: 'Tech B' },
      rows: [['8–10 AM', 'Dunn', 'Tune-up', 'Tech A', 'on_site'], ['1–3 PM', 'Vega', 'AC repair', 'Tech C', 'scheduled']],
      total: 3,
    },
    stops: [{ label: 'Lopez, urgent', phone: true }, { label: 'Dunn 8–10', up: true, phone: true }, { label: 'Vega 1–3' }, { label: 'Hunt 3–5', up: true }],
    picture: 'Four different places around town joined by a gold line, the first one an urgent call',
    board: [
      ['Tech A', [['8–10 AM', 'Navarro', 'Water heater'], ['1–3 PM', 'Diaz', 'Panel check']]],
      ['Tech B', [['10–12', 'Gray', 'Leak repair'], ['3–5 PM', 'Ford', 'Drain']]],
      ['Tech C', [['9–11 AM', 'Kim', 'AC repair'], ['1–3 PM', 'Nolan', 'Tune-up']]],
    ],
    rows: [
      { name: 'Card and bank payments', line: 'Customers pay from a link; it records itself.' },
      clockRow,
      portalRow,
    ],
    todayAnswer: 'Tech A is at Dunn, Tech B has the Lopez emergency from 10 to 12, and Tech C is at Vega from 1.',
    today: [['Tech A · Dunn', 'On site', 'good'], ['Tech B · Lopez', '10 to 12', 'urgent'], ['Tech C · Vega', '1 to 3 PM']],
    due: [['Ortiz', '$890', 'wait'], ['Hale', '$240', 'wait']],
  },
  {
    id: 'builder',
    label: 'Home building',
    who: 'CRM for home builders',
    headline: ['Every lot.', 'Every trade.', 'On track.'],
    say: 'Bids, selections, stages and lot billing in one project.',
    customer: 'Bell',
    asked: 'We have a lot and want to build.',
    number: 'Project 27-0007',
    price: 412000,
    deposit: 20000,
    costs: [['Materials', 148000], ['Labor', 58000], ['Trade partners', 142000]],
    visit: 'Site visit',
    quote: 'Bid',
    signed: 'Signed',
    done: 'Built',
    nextStep: 'Schedule the build',
    worker: 'crew',
    work: 'New home',
    route: {
      title: 'On site today',
      sub: 'Orchard Run · Thursday, Mar 11',
      rows: [['7:00 AM', 'Lot 12', 'Framing', 'Framing partner', 'on_site'], ['8:00 AM', 'Lot 9', 'Paint', 'Finishes partner', 'on_site']],
      total: 3,
    },
    stops: [{ label: 'Slab · Lot 14', up: true, phone: true }, { label: 'Framing · Lot 12' }, { label: 'Dried in · Lot 11', up: true }, { label: 'Finished · Lot 9', phone: true }],
    picture: 'Four lots at four stages, from slab to finished house, joined by a gold line',
    board: [
      ['Site work partner', [['7:00 AM', 'Bell · Lot 14', 'New home'], ['2:00 PM', 'Lot 10', 'Staking']]],
      ['Framing partner', [['7:00 AM', 'Lot 12', 'Framing']]],
      ['Finishes partner', [['8:00 AM', 'Lot 9', 'Paint'], ['1:00 PM', 'Lot 11', 'Insulation']]],
    ],
    rows: [portalRow, { name: 'Stage templates', line: 'Start a new home or remodel from a list of stages.' }],
    todayAnswer: 'Framing is on Lot 12, finishes are on Lot 9, and plumbing starts on Lot 11 at 1:00.',
    today: [['Framing · Lot 12', 'On site', 'good'], ['Finishes · Lot 9', 'On site', 'good'], ['Plumbing · Lot 11', '1:00 PM']],
    due: [['Ortiz', '$18,400', 'wait'], ['Hale', '$6,200', 'wait']],
  },
  {
    id: 'roofing',
    label: 'Roofing',
    who: 'CRM for roofing companies',
    headline: ['Every inspection.', 'Every claim.', 'On one file.'],
    say: 'Door, inspection, claim, proposal and install on one file.',
    customer: 'Whitfield',
    asked: 'There are shingles in the yard.',
    number: 'Job 27-0031',
    price: 9850,
    deposit: 3000,
    costs: [['Materials', 2350], ['Labor', 1980], ['Dump and permit', 420]],
    visit: 'Inspection',
    quote: 'Proposal',
    signed: 'Signed',
    done: 'Installed',
    nextStep: 'Schedule the install',
    worker: 'crew',
    work: 'New roof',
    route: {
      title: 'Whitfield · 418 Alder Ridge Drive',
      sub: 'One file · Thursday, Mar 11',
      file: [['Inspection', 'Wed, Mar 3', 'good'], ['Claim', CLAIM_STAGE_LABELS.claim_approved, 'good'], ['Proposal', 'Signed Mon, Mar 8', 'good'], ['Install date', 'Not booked', 'wait']], // roofing-ok: the roofing sample, insurance work
      rows: [],
    },
    stops: [{ label: 'Inspection', up: true, phone: true }, { label: 'Claim', up: true, phone: true }, { label: 'Proposal', up: true }, { label: 'Install' }], // roofing-ok: the roofing sample
    picture: 'A roof with a gold line over four stops, from inspection to install',
    board: [
      ['Crew A', [['7:00 AM', 'Whitfield', 'New roof']]],
      ['Crew B', [['8:00 AM', 'Gray', 'Repair'], ['1:00 PM', 'Diaz', 'Repair']]],
      ['Crew C', [['9:00 AM', 'Kim', 'Gutters'], ['1:00 PM', 'Hunt', 'Gutters']]],
    ],
    rows: [
      { name: 'Contracts signed online', line: 'The homeowner signs; the PDF stays on the file.' },
      { name: 'Roof age and solar', line: 'Extra layers on the door knocking map.' },
    ],
    todayAnswer: 'Crew A is at Dunn, Crew B is on a repair at Vega, and Crew C does gutters at 1:00.',
    today: [['Crew A · Dunn', 'On site', 'good'], ['Crew B · Vega', 'On site', 'good'], ['Crew C · gutters', '1:00 PM']],
    due: [['Ortiz', '$2,150', 'wait'], ['Hale', '$640', 'wait']],
  },
]

/** What the one-time startup covers. */
export const SETUP = [
  { title: 'Custom setup', body: 'Your team, paperwork and handoffs, set up before day one.' },
  { title: 'Custom development', body: 'Need something we don’t have? We price it with you first.' },
  { title: 'Business coaching', body: 'If you want it: costs, sales habits and cleaner operations.' },
] as const
