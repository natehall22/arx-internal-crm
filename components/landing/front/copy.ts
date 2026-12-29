/**
 * The front page's words and its sample data: one believable day per trade, the same people everywhere on the page.
 * Only what that company type really has (lib/industry-profiles.ts: its own words; lib/org-features.ts: its modules).
 * The moment shown is Thursday, Mar 11, 2027, mid-morning. Each sample customer has one piece of work that still needs a date
 * (Tue, Mar 16). Records dated after "today" say they show the finished job; the builder's home is still in progress.
 * Finished jobs (past due, reviews) never appear on today's work.
 */

export type TradeId = 'lawn' | 'cleaning' | 'service' | 'builder' | 'roofing'
/** A list line: words, value, and an optional small signal. */
export type Line = [string, string, ('good' | 'wait' | 'urgent')?]
/** One step of a customer's record. */
export type Step = { when: string; title: string; text?: string; said?: string; signed?: boolean; planned?: boolean }
/** A row of today's schedule, as the CRM's Today screen lists it. */
export type DayRow = [time: string, where: string, work: string, crew: string, pill: 'on_site' | 'scheduled' | 'done']
/** The piece of the CRM on the opening picture: three rows of today's schedule (an urgent call counts as the first). */
export type Route = {
  title: string
  sub: string
  /** An urgent call, first and marked Emergency. */
  urgent?: { who: string; arrive: string; tech: string }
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
  /** What was quoted, line by line: what, how much of it, its price. The lines add up to `price`. */
  scope: { title: string; lines: [string, string, number][] }
  visit: string
  quote: string
  signed: 'Approved' | 'Signed'
  done: string
  /** What this company calls the people it sends out. */
  worker: 'crew' | 'tech'
  /** What a column of the schedule is, when it is not the worker (a builder schedules trades). */
  column?: string
  route: Route
  /** The four stops on the opening picture, in order. */
  stops: [Stop, Stop, Stop, Stop]
  /** What the picture shows, for someone who cannot see it. */
  picture: string
  work: string
  /** What is being put on the schedule, when it is not the whole job (a builder books one stage). */
  booking?: string
  /** When they said yes. */
  agreed: string
  /** Stage payments (label, date, amount). Without them: the deposit, then the rest when the work is done. */
  paid?: [string, string, number][]
  /** A record that is not the usual call, quote, yes, work, payment. */
  history?: Step[]
  /** Tuesday's Day view: a column per crew or tech, each card time, who, what, hours. The sample booking is the first card. */
  board: [string, [string, string, string, number][]][]
  /** A job still waiting for a day: Not assigned in the Schedule picture (pictures.ts). */
  waiting: [string, string, number]
  rows: Row[]
  /**
   * Today as the AI connector can tell it, and nothing more: a visit has its crew (list_visits), a job its number (list_schedule),
   * neither has a time. A home in progress keeps its first crew's date there, so the builder asks about one home instead: its trades and
   * where each stands (get_job_summary). Only tools every company gets, never the paid add-on's.
   */
  todayAsk: string
  todayTitle?: string
  todayAnswer: string
  /** The records behind the two answers: today's work, and who is past due. */
  today: Line[]
  due: [string, string, 'wait'][]
}

export const money = (n: number) => `$${n.toLocaleString('en-US')}`
export const paidToDate = (t: { deposit: number; paid?: [string, string, number][] }) => (t.paid ? t.paid.reduce((n, p) => n + p[2], 0) : t.deposit)
export const balance = (t: { price: number; deposit: number; paid?: [string, string, number][] }) => t.price - paidToDate(t)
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
    say: 'A missed mow loses a customer. Every visit stays on the calendar, crew and all.',
    customer: 'Mercer',
    asked: 'The front beds need new mulch.',
    number: 'Project 27-0018',
    price: 2480,
    deposit: 800,
    costs: [['Materials', 610], ['Labor', 720]],
    scope: { title: 'What we quoted', lines: [['Hardwood mulch', '12 yards', 1140], ['Bed edging', '180 ft', 540], ['Shrub trimming', '14 shrubs', 380], ['Cleanup and haul away', '1 load', 420]] },
    visit: 'Estimate visit',
    quote: 'Quote',
    signed: 'Approved',
    done: 'Done',
    worker: 'crew',
    work: 'Beds and mulch',
    agreed: 'Mar 8',
    waiting: ['Park', 'Mulch', 3],
    route: {
      title: 'Today’s route',
      sub: 'Crew B · Thursday, Mar 11',
      rows: [['8:00 AM', '14 Larkspur Court', 'Weekly mowing', '', 'done'], ['9:15 AM', '9 Fern Street', 'Weekly mowing', '', 'on_site'], ['10:30 AM', '22 Cole Avenue', 'Bed cleanup', '', 'scheduled']],
      total: 4,
    },
    stops: [{ label: 'Larkspur 8:00', phone: true }, { label: 'Fern 9:15', phone: true }, { label: 'Cole 10:30' }, { label: 'Birch 1:00', up: true }],
    picture: 'Four mowed properties joined by a gold route line with four stops',
    board: [
      ['Crew A', [['8:00 AM', 'Mercer', 'Beds and mulch', 4], ['1:00 PM', 'Diaz', 'Weekly mowing', 2]]],
      ['Crew B', [['8:30 AM', 'Gray', 'Fertilizing', 2], ['11:00 AM', 'Nolan', 'Mowing', 1]]],
      ['Crew C', [['10:00 AM', 'Kim', 'Cleanup', 3], ['1:00 PM', 'Hunt', 'Aeration', 2]]],
    ],
    rows: [onlineQuotes, clockRow, portalRow],
    todayAsk: 'Who is working where today?',
    todayAnswer: 'Crew A has Dunn, Crew B has four stops, and Crew C has Vega.',
    today: [['Dunn', 'Crew A'], ['Larkspur, Fern, Cole and Birch', 'Crew B'], ['Vega', 'Crew C']],
    due: [['Ortiz', '$1,150', 'wait'], ['Hale', '$420', 'wait']],
  },
  {
    id: 'cleaning',
    label: 'Exterior cleaning',
    who: 'CRM for exterior cleaning companies',
    headline: ['Every customer.', 'Every wash.', 'On repeat.'],
    say: 'Don’t wait for them to call again. Book the next wash before you leave.',
    customer: 'Ellis',
    asked: 'Can you wash the house before April?',
    number: 'Job 27-0042',
    price: 640,
    deposit: 200,
    costs: [['Supplies', 45], ['Labor', 180]],
    scope: { title: 'What we quoted', lines: [['House wash', '1,900 sq ft', 380], ['Driveway', '700 sq ft', 175], ['Front walk and porch', '260 sq ft', 85]] },
    visit: 'Estimate',
    quote: 'Quote',
    signed: 'Approved',
    done: 'Done',
    worker: 'crew',
    work: 'House wash',
    agreed: 'Mar 8',
    waiting: ['Park', 'Driveway', 2],
    route: {
      title: 'Today’s jobs',
      sub: 'Thursday, Mar 11 · Harbor Court is back in June',
      rows: [['8:00 AM', 'Dunn', 'Driveway', 'Crew A', 'on_site'], ['9:00 AM', '15 Orchard Street', 'Windows', 'Crew B', 'on_site'], ['11:00 AM', '92 Harbor Court', 'House wash', 'Crew B', 'scheduled']],
      total: 4,
    },
    stops: [{ label: 'March', phone: true }, { label: 'June' }, { label: 'September', up: true, phone: true }, { label: 'December' }],
    picture: 'A house and driveway, the left half green with algae and the right half washed white, inside a gold loop with four visits a year',
    board: [
      ['Crew A', [['8:00 AM', 'Ellis', 'House wash', 4], ['1:00 PM', 'Diaz', 'Driveway', 2]]],
      ['Crew B', [['8:30 AM', 'Gray', 'Windows', 2], ['11:00 AM', 'Nolan', 'House wash', 3]]],
      ['Crew C', [['9:00 AM', 'Kim', 'Soft wash', 3], ['1:00 PM', 'Hunt', 'Gutters', 2]]],
    ],
    rows: [onlineQuotes, { name: 'Door knocking map', line: 'A pin for every door your reps visit.' }],
    todayAsk: 'Who is working where today?',
    todayAnswer: 'Crew A has Dunn, Crew B has Orchard Street and Harbor Court, and Crew C has Vega.',
    today: [['Dunn', 'Crew A'], ['15 Orchard Street', 'Crew B'], ['92 Harbor Court', 'Crew B'], ['Vega', 'Crew C']],
    due: [['Ortiz', '$385', 'wait'], ['Hale', '$210', 'wait']],
  },
  {
    id: 'service',
    label: 'Service trades',
    who: 'CRM for plumbing, HVAC and electrical companies',
    headline: ['Every call.', 'Every tech.', 'On time.'],
    say: 'One emergency can wreck the day. Flag it and keep every other arrival in view.',
    customer: 'Navarro',
    asked: 'Our water heater is 14 years old. We want to replace it.',
    number: 'Job 27-0114',
    price: 1850,
    deposit: 500,
    costs: [['Parts', 780], ['Labor', 300]],
    scope: { title: 'What we quoted', lines: [['50 gallon gas water heater', '1', 1120], ['Installation', '4 hours', 480], ['Permit', '1', 160], ['Haul away the old one', '1', 90]] },
    visit: 'Estimate',
    quote: 'Quote',
    signed: 'Approved',
    done: 'Done',
    worker: 'tech',
    work: 'Water heater',
    agreed: 'Mar 8',
    waiting: ['Park', 'Drain cleaning', 2],
    route: {
      title: 'Today’s calls',
      sub: 'Thursday, Mar 11 · arrival windows',
      urgent: { who: 'Lopez · water heater leak', arrive: '8:00 – 10:00 AM', tech: 'Tech B' },
      rows: [['10–12', 'Dunn', 'No cooling', 'Tech A', 'scheduled'], ['1–3 PM', 'Vega', 'Breaker trips', 'Tech C', 'scheduled']],
      total: 4,
    },
    stops: [{ label: 'Emergency · Lopez', phone: true }, { label: 'Dunn 10–12', up: true }, { label: 'Vega 1–3', up: true }, { label: 'Hunt 3–5', up: true }],
    picture: 'A burst water heater lit up at one house while the three other calls around town wait in the dark, all joined by a gold line',
    board: [
      ['Tech A', [['8–10 AM', 'Navarro', 'Water heater', 2], ['1–3 PM', 'Diaz', 'Panel check', 2]]],
      ['Tech B', [['10–12', 'Gray', 'Leak repair', 2], ['3–5 PM', 'Ford', 'Drain', 2]]],
      ['Tech C', [['9–11 AM', 'Kim', 'AC repair', 2], ['1–3 PM', 'Nolan', 'Tune-up', 2]]],
    ],
    rows: [
      { name: 'Card and bank payments', line: 'Switch on online payments and customers pay from a link; it records itself.' },
      clockRow,
      portalRow,
    ],
    todayAsk: 'Who is working where today?',
    todayAnswer: 'Tech B has Lopez and Hunt, Tech A has Dunn, and Tech C has Vega.',
    today: [['Lopez', 'Tech B'], ['Dunn', 'Tech A'], ['Vega', 'Tech C'], ['Hunt', 'Tech B']],
    due: [['Ortiz', '$890', 'wait'], ['Hale', '$240', 'wait']],
  },
  {
    id: 'builder',
    label: 'Home building',
    who: 'CRM for home builders',
    headline: ['Every lot.', 'Every trade.', 'On track.'],
    say: 'One late trade holds up the whole lot. See every lot, trade and payment.',
    customer: 'Bell',
    asked: 'We have a lot and want to build.',
    number: 'Project 26-0031',
    price: 412000,
    deposit: 20000,
    costs: [['Materials', 148000], ['Labor', 58000], ['Trade partners', 142000]],
    scope: { title: 'Payments', lines: [['Deposit', 'Paid Sep 14', 20000], ['Slab', 'Paid Nov 20', 61800], ['Framing', 'Paid Jan 29', 103000], ['Dried in', 'Paid Feb 26', 82400], ['Closing', 'Not due yet', 144800]] },
    visit: 'Site visit',
    quote: 'Bid',
    signed: 'Signed',
    done: 'Built',
    worker: 'crew',
    column: 'trade',
    work: 'New home',
    booking: 'Drywall',
    agreed: 'Sep 14',
    paid: [['Deposit', 'Sep 14', 20000], ['Slab', 'Nov 20', 61800], ['Framing', 'Jan 29', 103000], ['Dried in', 'Feb 26', 82400]],
    history: [
      { when: 'Aug 2026', title: 'Phone call', said: 'We have a lot and want to build.', text: 'Site visit set' },
      { when: 'Sep 2026', title: 'Contract signed', text: 'Lot 15, Orchard Run. $20,000 deposit paid', signed: true },
      { when: 'Nov 2026', title: 'Slab', text: 'Stage payment of $61,800 paid' },
      { when: 'Jan 2027', title: 'Framing', text: 'Stage payment of $103,000 paid' },
      { when: 'Feb 2027', title: 'Dried in', text: 'Stage payment of $82,400 paid' },
      { when: 'Planned for June', title: 'Final walk', text: 'The balance is due at closing', planned: true },
    ],
    waiting: ['Lot 16', 'Staking', 2],
    route: {
      title: 'On site today',
      sub: 'Orchard Run · Thursday, Mar 11',
      rows: [['7:00 AM', 'Lot 12', 'Framing', '', 'on_site'], ['8:00 AM', 'Lot 8', 'Paint', '', 'on_site'], ['1:00 PM', 'Lot 11', 'Insulation', '', 'scheduled']],
    },
    stops: [{ label: 'Slab · Lot 14', up: true }, { label: 'Framing · Lot 12', up: true, phone: true }, { label: 'Dried in · Lot 11', up: true }, { label: 'Finished · Lot 9', phone: true }],
    picture: 'Four lots at four stages, from slab to finished house, joined by a gold line',
    board: [
      ['Finishes partner', [['7:00 AM', 'Bell · Lot 15', 'Drywall', 6], ['1:00 PM', 'Lot 8', 'Paint', 2]]],
      ['Framing partner', [['7:00 AM', 'Lot 12', 'Framing', 8]]],
      ['Site work partner', [['7:00 AM', 'Lot 10', 'Footings', 6], ['2:00 PM', 'Lot 17', 'Staking', 2]]],
    ],
    rows: [{ name: 'Bids approved online', line: 'The buyer opens a link and approves it.' }, portalRow],
    todayAsk: 'Where does the Bell home stand?',
    todayTitle: 'Bell · Project 26-0031',
    todayAnswer: 'Slab, framing and roof are done. Drywall still needs a date.',
    today: [['Slab', 'Done', 'good'], ['Framing', 'Done', 'good'], ['Roof', 'Done', 'good'], ['Drywall', 'Not scheduled', 'wait']],
    due: [['Ortiz', '$18,400', 'wait'], ['Hale', '$6,200', 'wait']],
  },
  {
    id: 'roofing',
    label: 'Roofing',
    who: 'CRM for roofing companies',
    headline: ['Every inspection.', 'Every roof.', 'In one file.'],
    say: 'A bad count eats the profit. Measured squares go straight into the proposal.',
    customer: 'Whitfield',
    asked: 'Our roof is 19 years old. Can you take a look?',
    number: 'Job 27-0031',
    price: 9850,
    deposit: 3000,
    costs: [['Materials', 3100], ['Labor', 2390], ['Dump and permit', 420]],
    scope: { title: 'Measured and quoted', lines: [['Architectural shingles', '18 squares', 6480], ['Tear off', '18 squares', 1620], ['Ridge, edge and underlayment', '305 ft', 1330], ['Dump and permit', '1', 420]] }, // roofing-ok: the roofing sample
    visit: 'Inspection',
    quote: 'Proposal',
    signed: 'Signed',
    done: 'Installed',
    worker: 'crew',
    work: 'New roof',
    agreed: 'Mar 8',
    history: [
      { when: 'Mon, Mar 1', title: 'Phone call', said: 'Our roof is 19 years old. Can you take a look?', text: 'Inspection set for Wed, Mar 3' },
      { when: 'Wed, Mar 3', title: 'Roof measured', text: '18 squares, 6/12 pitch, straight into the proposal' },
      { when: 'Thu, Mar 4', title: 'Proposal sent', text: 'New roof, $9,850, with a $3,000 deposit' },
      { when: 'Mon, Mar 8', title: 'Proposal signed', signed: true },
      { when: 'Tue, Mar 16', title: 'Work day', text: 'Crew A, 7:00 AM' },
      { when: 'Wed, Mar 17', title: 'Final invoice paid', text: '$6,850 balance received' },
    ],
    waiting: ['Park', 'Repair', 3],
    route: {
      title: 'Today’s installs',
      sub: 'Thursday, Mar 11',
      rows: [['7:00 AM', '63 Mill Pond Road', 'New roof', 'Crew A', 'on_site'], ['8:00 AM', 'Vega', 'Repair', 'Crew B', 'on_site'], ['1:00 PM', 'Kim', 'Gutters', 'Crew C', 'scheduled']],
    },
    stops: [{ label: 'Inspected', phone: true }, { label: 'Measured', up: true }, { label: 'Proposal', up: true }, { label: 'Installed', phone: true }],
    picture: 'A roof with its front slope measured, its edges marked in feet, and a gold line over four stops from inspection to install',
    board: [
      ['Crew A', [['7:00 AM', 'Whitfield', 'New roof', 8]]],
      ['Crew B', [['8:00 AM', 'Gray', 'Repair', 3], ['1:00 PM', 'Diaz', 'Repair', 2]]],
      ['Crew C', [['9:00 AM', 'Kim', 'Gutters', 3], ['1:00 PM', 'Hunt', 'Gutters', 3]]],
    ],
    rows: [
      { name: 'Contracts signed online', line: 'The homeowner signs; the PDF stays on the file.' },
      { name: 'Door knocking map', line: 'A pin for every door your reps visit.' },
      { name: 'Insurance claims', line: 'When there is a claim, its stage and adjuster stay on the job.' }, // roofing-ok: insurance work, one line of the roofing sample
    ],
    todayAsk: 'What is on the schedule today?',
    todayAnswer: 'Three jobs: 63 Mill Pond Road, Vega and Kim.',
    today: [['63 Mill Pond Road', '27-0029'], ['Vega', '27-0033'], ['Kim', '27-0035']],
    due: [['Ortiz', '$2,150', 'wait'], ['Hale', '$640', 'wait']],
  },
]

/**
 * The prices (Nathan, 2026-12-28): a flat price per company, unlimited people on every plan; the features are the difference.
 * What each plan includes must match lib/plan-presets.ts, which is what a new company is really given.
 */
export const PLANS = [
  { name: 'Essentials', price: '$199', body: 'Customers, quotes, online signing, scheduling, crew photos, invoices, online payments, repeat service plans and a page for your customers.', setup: 'No setup fee.' },
  { name: 'Growth', price: '$399', body: 'Everything in Essentials, plus payroll and commissions, a time clock, job costs and profit, purchase orders, equipment and full reports.', setup: '$750 one-time setup, or $1,500 if we move your data over for you.' },
  { name: 'Door-to-door', price: '+$299', body: 'Add it to either plan if you knock doors: a map for your reps, follow-ups on every door, and sales contests.', setup: '' },
] as const
export const EVERYONE = 'One price for the whole company. Unlimited people on every plan.'
/** Development is not part of any setup fee. */
export const CUSTOM_WORK = 'Need something we don’t have? We quote it separately, before any work.'
/**
 * The door-to-door section. Each point is something the canvass app does today (proof: CanvassTerritoriesEditor.tsx,
 * lib/canvass-territories.ts, lib/pin-follow-up.ts,
 * app/api/canvass/lead/route.ts, canvass/lib/offlineStore.ts, lib/reporting/rankings.ts and lib/sisu-contests-db.ts).
 * The price is the add-on's own row in PLANS, never typed twice.
 */
export const DOORS = {
  title: 'Know every door you’ve knocked.',
  say: 'Each knock is a pin with its result, so a return visit never lives only in one rep’s head.',
  points: [
    { title: 'Give every rep their streets', body: 'Draw an area on the map and assign it to reps or whole teams. Each rep sees theirs on their own map.' },
    { title: 'Come back when you said', body: 'Pick the day at the door. It goes on the rep’s task list, and on their calendar when it’s connected.' },
    { title: 'Book it at the door', body: 'Set the appointment from the pin. The customer is saved with it, and the quote opens with their name and address filled in.' },
    { title: 'See who is getting it done', body: 'Doors, appointments set and sales for each rep, with contests to chase.' },
  ],
  offline: 'Works with no signal: doors save on the phone and send when it is back.',
  price: `${PLANS[2].name} add-on, ${PLANS[2].price} a month on either plan`,
  /** The real pin colors, in the screen's own words (CanvassMap.tsx). */
  pins: [['Hot Lead', '#EF4444'], ['Go Back', '#F59E0B'], ['Not Home', '#9CA3AF'], ['Not Interested', '#6B7280'], ['Scheduled', '#10B981'], ['Sold $', '#15803d']],
  /** The shaded work area on the drawing. The real map shows its outline and fill, no name. */
  area: 'Work area',
  picture: 'The canvass map on a rep’s phone: their shaded work area, a pin on each knocked door, colored by what happened there, and a button to drop the next one',
} as const

/** Moving from another system: only what the import tools and the team really do (docs/jobber-import.md, docs/signed-documents-import.md, docs/support-access.md). */
export const MOVING = [
  { title: 'Your data', body: 'We help bring it over, or work with your IT team to get it done. From Jobber, that can include customers, properties, recurring work, your price list and past invoices.' },
  { title: 'Your signed contracts', body: 'Already signed somewhere else? Bring the PDFs. They are filed under the matching customer.' },
  { title: 'Setup and training', body: 'We set up your team, prices and paperwork, then show the office and the crews their own screens.' },
  { title: 'Support', body: 'When you are stuck, we can look at it with you, in your account, once you allow it.' },
] as const
