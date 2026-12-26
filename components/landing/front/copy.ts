/**
 * The front page's words and its sample data: one believable day per trade, the same people everywhere on the page.
 * Only what that company type really has (lib/industry-profiles.ts: its own words; lib/org-features.ts: its modules).
 * The moment shown is Thursday, Mar 11, 2027, mid-morning. Each sample job is sold and still needs a date (Tue, Mar 16).
 * Finished jobs (past due, reviews) never appear on today's work.
 */

export type TradeId = 'lawn' | 'cleaning' | 'service' | 'builder' | 'roofing'
/** A list line: words, value, and an optional small signal. */
export type Line = [string, string, ('good' | 'wait' | 'urgent')?]
export type Tile = { title: string; lines: Line[] }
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
  /** The large card in the opening: a drawing (Drawing.tsx) over two lines. */
  card: Tile & { sub: string }
  /** Twelve different backdrop tiles. */
  tiles: Tile[]
  work: string
  /** Tuesday's Day view: a column per crew or tech, each card time, who, what. The sample job is the first card. */
  board: [string, [string, string, string][]][]
  office: [string, string, string][]
  phone: { who: string; where: string; what: string; when: string; button: string; urgent?: boolean }
  rows: Row[]
  todayAnswer: string
  pastDue: string
}

export const money = (n: number) => `$${n.toLocaleString('en-US')}`
export const balance = (t: { price: number; deposit: number }) => t.price - t.deposit
export const costLines = (t: Trade): Line[] => [
  ['Sold', money(t.price)],
  ...t.costs.map(([k, v]): Line => [k, money(v)]),
  ['Left before overhead', money(t.costs.reduce((n, [, c]) => n - c, t.price))],
]

const tile = (title: string, ...lines: Line[]): Tile => ({ title, lines })

/** The two tiles every trade builds from its sample job, so the numbers cannot disagree. */
function jobTiles(t: Omit<Trade, 'tiles'>, work: string): Tile[] {
  return [
    tile(t.customer, [work, money(t.price)], [t.signed, 'Mar 8', 'good'], ['Date', 'Not booked', 'wait'], ['Next', t.nextStep]),
    tile(`${t.customer} · cost`, ...costLines(t as Trade).slice(-4)),
  ]
}

function build(t: Omit<Trade, 'tiles'>, tiles: Tile[]): Trade {
  const [job, cost] = jobTiles(t, t.work)
  // the job and its cost sit in different columns of the wall
  return { ...t, tiles: [...tiles.slice(0, 5), job, ...tiles.slice(5), cost] }
}

const onlineQuotes: Row = { name: 'Quotes approved online', line: 'The customer opens a link and approves it.' }
const clockRow: Row = { name: 'Time clock and hourly billing', line: 'Hours clocked on a phone become invoice lines.' }
const portalRow: Row = { name: 'Customer portal', line: 'Customers see their own visits, quotes and invoices.' }

export const TRADES: Trade[] = [
  build(
    {
      id: 'lawn',
      label: 'Lawn and landscape',
      who: 'CRM for lawn and landscape companies',
      headline: ['Every property.', 'Every visit.', 'On schedule.'],
      say: 'Measure the yard, send the quote, and keep every mowing visit on the calendar.',
      customer: 'Mercer',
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
      card: {
        title: 'Today’s route',
        sub: 'Crew B · Thursday, Mar 11',
        lines: [['9:15 Fern Street', 'On site', 'good'], ['10:30 Cole Avenue', 'Next', 'wait']],
      },
      board: [
        ['Crew A', [['8:00 AM', 'Mercer', 'Beds and mulch'], ['1:00 PM', 'Diaz', 'Weekly mowing']]],
        ['Crew B', [['8:30 AM', 'Gray', 'Fertilizing'], ['11:00 AM', 'Nolan', 'Mowing']]],
        ['Crew C', [['10:00 AM', 'Kim', 'Cleanup'], ['1:00 PM', 'Hunt', 'Aeration']]],
      ],
      office: [['Mercer', 'Approved, no date yet', 'Schedule'], ['Lopez', 'Quote not opened', 'Follow up'], ['Ortiz', 'Invoice past due', 'Remind']],
      phone: { who: 'Crew B', where: '9 Fern Street', what: 'Weekly mowing', when: '9:15 AM', button: 'Finish job' },
      rows: [onlineQuotes, clockRow, portalRow],
      todayAnswer: 'Crew A is at Dunn, Crew B is on Fern Street, and Crew C starts at Vega at 1:00.',
      pastDue: 'Ortiz $1,150 and Hale $420',
    },
    [
      tile('Crews today', ['Crew A · Dunn', 'On site', 'good'], ['Crew B · Fern St', 'On site', 'good'], ['Crew C · Vega', '1:00 PM']),
      tile('Quotes', ['Reed · sod', 'Opened', 'good'], ['Shah · cleanup', 'Approved', 'good'], ['Lopez · mulch', 'Not opened', 'wait']),
      tile('Measure yard', ['Lawn', '8,400 sq ft'], ['Beds', '640 sq ft'], ['Edging', '210 ft'], ['Mulch', '6 cu yd']),
      tile('New leads', ['Adams', 'Website'], ['Brooks', 'Referral'], ['Chen', 'Phone call']),
      tile('Tomorrow', ['Cedar Court', 'Mowing'], ['Maple Drive', 'Mowing'], ['Nolan', 'Cleanup']),
      tile('Calls to return', ['Diaz', '10:00'], ['Evans', 'This afternoon'], ['Ford', 'Voicemail', 'wait']),
      tile('Photos today', ['Dunn · beds', '6'], ['Larkspur Court', '2'], ['Fern Street', '1']),
      tile('Emails sent', ['Reminder · Dunn', 'Sent', 'good'], ['On the way · Fern', 'Sent', 'good'], ['Done · Larkspur', 'Sent', 'good']),
      tile('Reviews to ask for', ['Park', 'Done Mar 9', 'wait'], ['Kim', 'Done Mar 8', 'wait'], ['Soto', 'Asked', 'good']),
      tile('Money due', ['Ortiz', '$1,150', 'wait'], ['Hale', '$420', 'wait'], ['Mercer', 'When done'], ['Park', 'Paid', 'good']),
    ],
  ),
  build(
    {
      id: 'cleaning',
      label: 'Exterior cleaning',
      who: 'CRM for exterior cleaning companies',
      headline: ['Every customer.', 'Every wash.', 'On repeat.'],
      say: 'Quote the wash, book the crew, and let repeat visits schedule themselves.',
      customer: 'Ellis',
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
      card: {
        title: 'Ellis · window plan',
        sub: '92 Harbor Court · visits by month',
        lines: [['How often', 'Every 3 months'], ['Each visit', '$180']],
      },
      board: [
        ['Crew A', [['8:00 AM', 'Ellis', 'House wash'], ['1:00 PM', 'Diaz', 'Driveway']]],
        ['Crew B', [['8:30 AM', 'Gray', 'Windows'], ['11:00 AM', 'Nolan', 'House wash']]],
        ['Crew C', [['9:00 AM', 'Kim', 'Soft wash'], ['1:00 PM', 'Hunt', 'Gutters']]],
      ],
      office: [['Ellis', 'Approved, no date yet', 'Schedule'], ['Lopez', 'Quote not opened', 'Follow up'], ['Ortiz', 'Invoice past due', 'Remind']],
      phone: { who: 'Crew B', where: '15 Orchard Street', what: 'Window cleaning', when: '9:00 AM', button: 'Mark done' },
      rows: [onlineQuotes, { name: 'Door knocking map', line: 'A pin for every door your reps visit.' }],
      todayAnswer: 'Crew A is at Dunn, Crew B is on Orchard Street, and Crew C starts at Vega at 1:00.',
      pastDue: 'Ortiz $385 and Hale $210',
    },
    [
      tile('Crews today', ['Crew A · Dunn', 'On site', 'good'], ['Crew B · Orchard', 'On site', 'good'], ['Crew C · Vega', '1:00 PM']),
      tile('Quotes', ['Reed · windows', 'Opened', 'good'], ['Shah · driveway', 'Approved', 'good'], ['Lopez · roof wash', 'Not opened', 'wait']),
      tile('Doors today', ['Knocked', '38'], ['Talked to', '11'], ['New leads', '3']),
      tile('New leads', ['Adams', 'Website'], ['Brooks', 'Referral'], ['Chen', 'Door knock']),
      tile('Tomorrow', ['Cedar Court', 'Gutters'], ['Maple Drive', 'Driveway'], ['Nolan', 'House wash']),
      tile('Calls to return', ['Diaz', '10:00'], ['Evans', 'This afternoon'], ['Ford', 'Voicemail', 'wait']),
      tile('Photos today', ['Dunn · before', '4'], ['Orchard Street', '2'], ['Kim · after', '5']),
      tile('Plan visits', ['Cole · windows', 'Mon 15'], ['Gray · windows', 'Tue 16'], ['Hunt · gutters', 'Tue 16']),
      tile('Reviews to ask for', ['Park', 'Done Mar 9', 'wait'], ['Kim', 'Done Mar 8', 'wait'], ['Soto', 'Asked', 'good']),
      tile('Money due', ['Ortiz', '$385', 'wait'], ['Hale', '$210', 'wait'], ['Ellis', 'When done'], ['Park', 'Paid', 'good']),
    ],
  ),
  build(
    {
      id: 'service',
      label: 'Service trades',
      who: 'CRM for plumbing, HVAC and electrical companies',
      headline: ['Every call.', 'Every tech.', 'On time.'],
      say: 'Book the arrival window, send the tech, and flag the emergencies.',
      customer: 'Navarro',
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
      card: {
        title: 'Lopez · no heat',
        sub: '31 Juniper Street',
        lines: [['Arrive', '10 to 12'], ['Alert to Tech B', 'Sent', 'good']],
      },
      board: [
        ['Tech A', [['8–10 AM', 'Navarro', 'Water heater'], ['1–3 PM', 'Diaz', 'Panel check']]],
        ['Tech B', [['10–12', 'Gray', 'Leak repair'], ['3–5 PM', 'Ford', 'Drain']]],
        ['Tech C', [['9–11 AM', 'Kim', 'AC repair'], ['1–3 PM', 'Nolan', 'Tune-up']]],
      ],
      office: [['Navarro', 'Approved, no date yet', 'Schedule'], ['Walsh', 'Quote not opened', 'Follow up'], ['Ortiz', 'Invoice past due', 'Remind']],
      phone: { who: 'Tech B', where: '31 Juniper Street', what: 'No heat', when: '10 to 12', button: 'Start job', urgent: true },
      rows: [
        { name: 'Card and bank payments', line: 'Customers pay from a link; it records itself.' },
        clockRow,
        portalRow,
      ],
      todayAnswer: 'Tech A is at Dunn, Tech B has the Lopez emergency from 10 to 12, and Tech C is at Vega from 1.',
      pastDue: 'Ortiz $890 and Hale $240',
    },
    [
      tile('Techs today', ['Tech A · Dunn', 'On site', 'good'], ['Tech B · Lopez', 'Emergency', 'urgent'], ['Tech C · Vega', '1–3 PM']),
      tile('Quotes', ['Reed · panel', 'Opened', 'good'], ['Shah · heat pump', 'Approved', 'good'], ['Walsh · repipe', 'Not opened', 'wait']),
      tile('Parts on hand', ['Capacitors', 'Low', 'wait'], ['Wax rings', '12'], ['Filters', '30']),
      tile('New leads', ['Adams', 'Website'], ['Brooks', 'Referral'], ['Chen', 'Phone call']),
      tile('Dispatch today', ['8–10 AM', 'Dunn'], ['10–12', 'Lopez', 'urgent'], ['1–3 PM', 'Vega'], ['3–5 PM', 'Hunt']),
      tile('Maintenance visits', ['Cole · tune-up', 'Fri 12'], ['Gray · water heater', 'Mon 15'], ['Nolan · tune-up', 'Tue 16'], ['Soto · drain', 'Wed 17']),
      tile('Trucks and tools', ['Van 2 service', 'Mar 19', 'wait'], ['Drain camera', 'Tech A'], ['Trailer tags', 'April']),
      tile('Tasks', ['Call Walsh', 'Today', 'wait'], ['Order heater', 'Fri 12'], ['Permit copy', 'Mon 15']),
      tile('Emails sent', ['Reminder · Dunn', 'Sent', 'good'], ['On the way · Dunn', 'Sent', 'good'], ['Done · Kim', 'Sent', 'good']),
      tile('Money due', ['Ortiz', '$890', 'wait'], ['Hale', '$240', 'wait'], ['Navarro', 'When done'], ['Park', 'Paid', 'good']),
    ],
  ),
  build(
    {
      id: 'builder',
      label: 'Home building',
      who: 'CRM for home builders',
      headline: ['Every lot.', 'Every trade.', 'On track.'],
      say: 'Bids, selections, stages and lot billing in one project.',
      customer: 'Bell',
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
      card: {
        title: 'Orchard Run',
        sub: 'Lots 5 to 12',
        lines: [['Lot 12 framing', 'In progress', 'good'], ['Lot 12 roofing', 'Mon, Mar 22', 'wait']],
      },
      board: [
        ['Site work partner', [['7:00 AM', 'Bell · Lot 14', 'New home'], ['2:00 PM', 'Lot 10', 'Staking']]],
        ['Framing partner', [['7:00 AM', 'Lot 12', 'Framing']]],
        ['Finishes partner', [['8:00 AM', 'Lot 9', 'Paint'], ['1:00 PM', 'Lot 11', 'Insulation']]],
      ],
      office: [['Bell', 'Signed, no start date', 'Schedule'], ['Walsh', 'Bid not opened', 'Follow up'], ['Lot 11', 'Cabinets not chosen', 'Ask']],
      phone: { who: 'Framing partner', where: 'Lot 12, Orchard Run', what: 'Framing', when: '7:00 AM', button: 'Mark done' },
      rows: [portalRow, { name: 'Stage templates', line: 'Start a new home or remodel from a list of stages.' }],
      todayAnswer: 'Framing is on Lot 12, finishes are on Lot 9, and plumbing starts on Lot 11 at 1:00.',
      pastDue: 'Ortiz $18,400 and Hale $6,200',
    },
    [
      tile('On site today', ['Framing · Lot 12', 'On site', 'good'], ['Finishes · Lot 9', 'On site', 'good'], ['Plumbing · Lot 11', '1:00 PM']),
      tile('Bids', ['Reed · remodel', 'Opened', 'good'], ['Shah · new home', 'Signed', 'good'], ['Walsh · addition', 'Not opened', 'wait']),
      tile('Master invoice', ['Lot 5', '$12,400'], ['Lot 6', '$11,200'], ['Lot 8', '$13,650'], ['One payment', '$37,250']),
      tile('Selections', ['Lot 9 · flooring', 'Chosen', 'good'], ['Lot 11 · cabinets', 'Waiting', 'wait'], ['Lot 12 · windows', 'Chosen', 'good']),
      tile('Daily log', ['Lot 12', 'Walls up'], ['Lot 9', 'Trim started'], ['Lot 11', 'Ready to plumb']),
      tile('Coming up', ['Lot 11 · drywall', 'Wed 17'], ['Lot 9 · walkthrough', 'Fri 19'], ['Lot 12 · roofing', 'Mar 22']),
      tile('New leads', ['Adams', 'Website'], ['Brooks', 'Referral'], ['Chen', 'Phone call']),
      tile('Calls to return', ['Diaz', '10:00'], ['Evans', 'This afternoon'], ['Ford', 'Voicemail', 'wait']),
      tile('Photos today', ['Lot 12 · framing', '4'], ['Lot 9 · trim', '3'], ['Lot 11', '2']),
      tile('Money due', ['Ortiz', '$18,400', 'wait'], ['Hale', '$6,200', 'wait'], ['Bell', 'Not yet due'], ['Park', 'Paid', 'good']),
    ],
  ),
  build(
    {
      id: 'roofing',
      label: 'Roofing',
      who: 'CRM for roofing companies',
      headline: ['Every inspection.', 'Every claim.', 'On one file.'],
      say: 'Door, inspection, claim, proposal and install on one file.',
      customer: 'Whitfield',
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
      card: {
        title: 'Whitfield · roof measured',
        sub: '418 Alder Ridge Drive',
        lines: [['Squares and pitch', '14.9 · 8/12'], ['Proposal', '$9,850']],
      },
      board: [
        ['Crew A', [['7:00 AM', 'Whitfield', 'New roof']]],
        ['Crew B', [['8:00 AM', 'Gray', 'Repair'], ['1:00 PM', 'Diaz', 'Repair']]],
        ['Crew C', [['9:00 AM', 'Kim', 'Gutters'], ['1:00 PM', 'Hunt', 'Gutters']]],
      ],
      office: [['Whitfield', 'Sold, no install date', 'Schedule'], ['Reed', 'Proposal not signed', 'Follow up'], ['Ortiz', 'Invoice past due', 'Remind']],
      phone: { who: 'Crew A', where: '63 Mill Pond Road', what: 'Roof replacement', when: '7:00 AM', button: 'Mark done' },
      rows: [
        { name: 'Contracts signed online', line: 'The homeowner signs; the PDF stays on the file.' },
        { name: 'Roof age and solar', line: 'Extra layers on the door knocking map.' },
      ],
      todayAnswer: 'Crew A is at Dunn, Crew B is on a repair at Vega, and Crew C does gutters at 1:00.',
      pastDue: 'Ortiz $2,150 and Hale $640',
    },
    [
      tile('Crews today', ['Crew A · Dunn', 'On site', 'good'], ['Crew B · Vega', 'On site', 'good'], ['Crew C · gutters', '1:00 PM']),
      tile('Proposals', ['Reed', 'Waiting', 'wait'], ['Shah', 'Signed', 'good'], ['Walsh', 'Waiting', 'wait']),
      tile('Claims', ['Adams', 'Adjuster Fri', 'wait'], ['Brooks', 'Approved', 'good'], ['Chen', 'Supplement', 'wait']),
      tile('Doors today', ['Knocked', '64'], ['Talked to', '19'], ['Inspections set', '3']),
      tile('Inspections today', ['Diaz', '11:00'], ['Evans', '2:00'], ['Ford', '4:00']),
      tile('Materials', ['Dunn', 'Delivered', 'good'], ['Whitfield', 'Not ordered', 'wait'], ['Shah', 'Ordered', 'good']),
      tile('Storm alerts', ['Hail', 'Tue, Mar 9'], ['Customers hit', '6', 'wait'], ['Open deals hit', '2']),
      tile('Roof measure', ['Squares', '14.9'], ['Ridge', '13 ft'], ['Hips', '91 ft'], ['Pitch', '8/12']),
      tile('Reviews to ask for', ['Park', 'Done Mar 9', 'wait'], ['Kim', 'Done Mar 8', 'wait'], ['Soto', 'Asked', 'good']),
      tile('Money due', ['Ortiz', '$2,150', 'wait'], ['Hale', '$640', 'wait'], ['Whitfield', 'When done'], ['Park', 'Paid', 'good']),
    ],
  ),
]

/** What the one-time startup covers, the same three things as today's live page. */
export const SETUP = [
  { title: 'Custom setup', body: 'Your team, paperwork and handoffs, set up before day one.' },
  { title: 'Custom development', body: 'A workflow or report you need that doesn’t exist yet gets built.' },
  { title: 'Business coaching', body: 'If you want it: costs, sales habits and cleaner operations.' },
] as const
