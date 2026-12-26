/**
 * The front page's words and its sample data: one made-up job per trade, the same job everywhere on the page.
 * Only what that company type really has (lib/industry-profiles.ts: its own words; lib/org-features.ts: its modules).
 * The moment shown is Thursday, Mar 11, 2027: the job is sold and needs a date; booking it puts it on Tue, Mar 16.
 */

/** Headline; the other two offered to the owner: "Run the whole company from one customer file." and "Know where every job stands." */
export const HEADLINE_LINES = ['Every job,', 'from first call', 'to final invoice.'] as const

export const LEDE = 'Leads, quotes, schedule and money on one customer file, for the office, the crew and the owner.'

export type TradeId = 'lawn' | 'cleaning' | 'service' | 'builder' | 'roofing'
/** A tile or list line: words, value, and an optional small signal. */
export type Line = [string, string, ('good' | 'wait')?]
export type Tile = { title: string; lines: Line[] }
export type Row = { name: string; line: string; detail: Line[] }

type Base = {
  id: TradeId
  label: string
  company: string
  customer: string
  street: string
  number: string
  work: string
  price: number
  deposit: number
  costs: [string, number][]
  /** The company's own words. */
  visit: string
  quote: string
  signed: 'Approved' | 'Signed'
  done: string
  nextStep: string
  crew: string
  crewButton: string
  /** What this company calls the people it sends out. */
  worker: 'crew' | 'tech'
  /** Tuesday's board: when the sample job starts, then two other stops (time, customer, who). */
  starts: string
  day: [string, string, string][]
  /** Other crews booked on the same day. */
  others: Line[]
  quotes: Tile
  upcoming: Tile
  tool: Tile
  own: Row[]
  quoting: Omit<Row, 'detail'> & { detail: Line[] }
}
export type Trade = Base & { steps: [string, string][]; tiles: Tile[]; rows: Row[] }

export const money = (n: number) => `$${n.toLocaleString('en-US')}`
export const balance = (t: { price: number; deposit: number }) => t.price - t.deposit
const left = (t: Base) => t.costs.reduce((n, [, c]) => n - c, t.price)

/** The tiles, steps and rows every trade shares, built from its one job so the numbers cannot disagree. */
function build(t: Base): Trade {
  const cost: Line[] = [['Sold', money(t.price)], ...t.costs.map(([k, v]): Line => [k, money(v)]), ['Left before overhead', money(left(t))]]
  const steps: [string, string][] = [
    ['Lead', 'Mon, Mar 1'],
    [t.visit, 'Wed, Mar 3'],
    [t.quote, 'Thu, Mar 4'],
    [t.signed, 'Mon, Mar 8'],
    ['Scheduled', 'Next'],
    [t.done, 'After the work'],
    ['Paid', 'Final invoice'],
  ]
  return {
    ...t,
    steps,
    tiles: [
      { title: 'Who owes what', lines: [[t.customer, money(balance(t)), 'wait'], ['Ortiz', '$1,150', 'wait'], ['Hale', '$420', 'wait'], ['Park', 'Paid', 'good']] },
      { title: t.worker === 'tech' ? 'Techs today' : 'Crews today', lines: t.others },
      t.quotes,
      { title: `${t.customer} · cost`, lines: cost.slice(-4) },
      { title: t.customer, lines: [[t.work, money(t.price)], [t.signed, 'Mar 8', 'good'], ['Date', 'Not booked', 'wait'], ['Next', t.nextStep]] },
      t.upcoming,
      { title: 'Reviews to ask for', lines: [['Park', 'Finished Mar 9', 'wait'], ['Reed', 'Finished Mar 8', 'wait'], ['Shah', 'Asked', 'good']] },
      t.tool,
    ],
    rows: [
      ...t.own,
      t.quoting,
      { name: 'The office', line: 'Money in, money owed and what is booked.', detail: [['Sold', money(t.price)], ['Deposit, Mar 8', money(t.deposit)], ['Balance owed', money(balance(t))], ['Booked', 'Not yet']] },
      { name: `The ${t.worker}`, line: 'Their day on a phone: where to go and what to do. No prices.', detail: [['Once booked', 'Tue, Mar 16'], [t.customer, t.street], ['Work', t.work], ['Buttons', `Directions · ${t.crewButton}`]] },
      { name: 'The owner', line: 'What it sold for, what it costs and what is left.', detail: cost },
    ],
  }
}

export const TRADES: Trade[] = [
  build({
    id: 'lawn',
    label: 'Lawn and landscape',
    company: 'Your Lawn Co.',
    customer: 'Mercer',
    street: '27 Willow Bend Lane',
    number: 'Project 27-0018',
    work: 'Beds and mulch',
    price: 2480,
    deposit: 800,
    costs: [['Materials', 610], ['Labor', 720]],
    visit: 'Estimate visit',
    quote: 'Quote',
    signed: 'Approved',
    done: 'Done',
    nextStep: 'Schedule the work',
    crew: 'Crew A',
    crewButton: 'Start job',
    worker: 'crew',
    starts: '8:00 AM',
    day: [['8:30 AM', 'Ortiz', 'Crew B'], ['1:00 PM', 'Hale', 'Crew C']],
    others: [['Crew A · Larkspur Ct', 'On site', 'good'], ['Crew B · Mowing route', 'On site', 'good'], ['Crew C · Fern St', '1:00 PM']],
    quotes: { title: 'Quotes', lines: [['Reed · sod', 'Opened', 'good'], ['Shah · cleanup', 'Approved', 'good'], ['Lopez · mulch', 'Not opened', 'wait']] },
    upcoming: { title: 'Next visits', lines: [['Larkspur Ct · mowing', 'Fri 12'], ['Fern St · mowing', 'Fri 12'], ['Cole Ave · mowing', 'Mon 15'], ['Reed · fertilizing', 'Wed 17']] },
    tool: { title: 'Measure yard', lines: [['Lawn', '8,400 sq ft'], ['Beds', '640 sq ft'], ['Edging', '210 ft'], ['Mulch', '6 cu yd']] },
    quoting: { name: 'Quotes', line: 'The customer opens a link and approves it online.', detail: [['Sent', 'Thu, Mar 4'], ['Opened', 'Thu, Mar 4'], ['Approved', 'Mon, Mar 8']] },
    own: [
      { name: 'Measure yard', line: 'Lawns, beds and edging drawn on the satellite photo.', detail: [['Lawn', '8,400 sq ft'], ['Beds', '640 sq ft'], ['Edging', '210 ft'], ['Mulch estimate', '6 cubic yards']] },
      { name: 'Recurring visits', line: 'Service plans put each visit on the calendar for you.', detail: [['Weekly mowing', 'Every Friday'], ['Season', 'Mar to Nov'], ['Crew clock', 'Hours on the job'], ['Billing', 'Per visit, month or hour']] },
    ],
  }),
  build({
    id: 'cleaning',
    label: 'Exterior cleaning',
    company: 'Your Cleaning Co.',
    customer: 'Ellis',
    street: '92 Harbor Court',
    number: 'Job 27-0042',
    work: 'House wash and gutters',
    price: 640,
    deposit: 200,
    costs: [['Supplies', 45], ['Labor', 180]],
    visit: 'Estimate',
    quote: 'Quote',
    signed: 'Approved',
    done: 'Done',
    nextStep: 'Schedule the service',
    crew: 'Crew A',
    crewButton: 'Mark done',
    worker: 'crew',
    starts: '8:00 AM',
    day: [['8:30 AM', 'Ortiz', 'Crew B'], ['1:00 PM', 'Hale', 'Crew C']],
    others: [['Crew A · Orchard St', 'On site', 'good'], ['Crew B · Windows', 'On site', 'good'], ['Crew C · Cole Ave', '1:00 PM']],
    quotes: { title: 'Quotes', lines: [['Reed · windows', 'Opened', 'good'], ['Shah · driveway', 'Approved', 'good'], ['Lopez · roof wash', 'Not opened', 'wait']] },
    upcoming: { title: 'Next visits', lines: [['Orchard St · windows', 'Fri 12'], ['Cole Ave · gutters', 'Mon 15'], ['Fern St · windows', 'Tue 16'], ['Shah · driveway', 'Wed 17']] },
    tool: { title: 'Ellis · window plan', lines: [['Every 3 months', '$180'], ['Next', 'Jun 16'], ['Then', 'Sep 15'], ['Then', 'Dec 15']] },
    quoting: { name: 'Quotes', line: 'The customer opens a link and approves it online.', detail: [['Sent', 'Thu, Mar 4'], ['Opened', 'Thu, Mar 4'], ['Approved', 'Mon, Mar 8']] },
    own: [
      { name: 'Service plans', line: 'Repeat work goes on the calendar by itself.', detail: [['Window cleaning', 'Every 3 months'], ['Each visit', '$180'], ['Next visit', 'Wed, Jun 16']] },
      { name: 'Door knocking', line: 'A map for your reps, with a pin for every door.', detail: [['Doors', 'Saved on the map'], ['Call back', 'Who and when'], ['Work areas', 'Set by you']] },
    ],
  }),
  build({
    id: 'service',
    label: 'Service trades',
    company: 'Your Service Co.',
    customer: 'Navarro',
    street: '56 Kettle Creek Road',
    number: 'Job 27-0114',
    work: 'Water heater replacement',
    price: 1850,
    deposit: 500,
    costs: [['Parts', 780], ['Labor', 300]],
    visit: 'Estimate',
    quote: 'Quote',
    signed: 'Approved',
    done: 'Done',
    nextStep: 'Schedule the work',
    crew: 'Tech A',
    crewButton: 'Start job',
    worker: 'tech',
    starts: '8–10 AM',
    day: [['10–12', 'Ortiz', 'Tech B · drain'], ['1–3 PM', 'Hale', 'Tech C · tune-up']],
    others: [['Tech A · Drain call', 'On site', 'good'], ['Tech B · No heat', 'Emergency', 'wait'], ['Tech C · Tune-up', '1–3 PM']],
    quotes: { title: 'Quotes', lines: [['Reed · panel', 'Opened', 'good'], ['Shah · heat pump', 'Approved', 'good'], ['Lopez · repipe', 'Not opened', 'wait']] },
    upcoming: { title: 'Maintenance visits', lines: [['Cole · HVAC tune-up', 'Fri 12'], ['Reed · water heater', 'Mon 15'], ['Shah · HVAC tune-up', 'Tue 16'], ['Park · drain check', 'Wed 17']] },
    tool: { title: 'Dispatch today', lines: [['8–10 AM', 'Reed'], ['10–12', 'Shah'], ['Emergency', 'Lopez', 'wait'], ['1–3 PM', 'Cole']] },
    quoting: { name: 'Quotes', line: 'The customer opens a link and approves it online.', detail: [['Sent', 'Thu, Mar 4'], ['Opened', 'Thu, Mar 4'], ['Approved', 'Mon, Mar 8']] },
    own: [
      { name: 'Arrival windows', line: 'Dispatch by day, with emergencies marked in red.', detail: [['Window', '8 to 10 AM'], ['Emergency', 'Marked in red'], ['Same day', 'The tech is alerted'], ['One-off visit', 'Booked in one step']] },
      { name: 'Maintenance plans', line: 'Repeat visits go on the calendar by themselves.', detail: [['HVAC tune-up', 'Every 6 months'], ['Each visit', '$129'], ['Billing', 'Per visit, month or hour']] },
    ],
  }),
  build({
    id: 'builder',
    label: 'Home building',
    company: 'Your Building Co.',
    customer: 'Bell',
    street: 'Lot 14, Orchard Run',
    number: 'Project 27-0007',
    work: 'New home build',
    price: 412000,
    deposit: 20000,
    costs: [['Materials', 148000], ['Labor', 61000], ['Trade partners', 142000]],
    visit: 'Site visit',
    quote: 'Bid',
    signed: 'Signed',
    done: 'Built',
    nextStep: 'Schedule the build',
    crew: 'Site work partner',
    crewButton: 'Mark done',
    worker: 'crew',
    starts: '8:00 AM',
    day: [['8:30 AM', 'Ortiz', 'Crew B'], ['1:00 PM', 'Hale', 'Crew C']],
    others: [['Framing · Lot 12', 'On site', 'good'], ['Finishes · Lot 9', 'On site', 'good'], ['Plumbing · Lot 11', '1:00 PM']],
    quotes: { title: 'Bids', lines: [['Reed · remodel', 'Opened', 'good'], ['Shah · new home', 'Signed', 'good'], ['Lopez · addition', 'Not opened', 'wait']] },
    upcoming: { title: 'Bell · stages', lines: [['Permits', 'Next', 'wait'], ['Site work', '5 days'], ['Foundation', '7 days'], ['Framing', '15 days']] },
    tool: { title: 'Master invoice', lines: [['Lot 9', '$12,400'], ['Lot 11', '$11,200'], ['Lot 12', '$13,650'], ['One payment', '$37,250']] },
    quoting: { name: 'Bids', line: 'Send the bid and collect the signature online.', detail: [['Sent', 'Thu, Mar 4'], ['Opened', 'Thu, Mar 4'], ['Signed', 'Mon, Mar 8']] },
    own: [
      { name: 'Lots, billed together', line: 'One invoice and one payment for several finished houses.', detail: [['Lot 9', '$12,400'], ['Lot 11', '$11,200'], ['Lot 12', '$13,650'], ['One payment', '$37,250']] },
      { name: 'Run the project', line: 'Budget, selections, stage schedule and daily log.', detail: [['Budget', 'By cost code'], ['Selections', 'With allowances'], ['Schedule', 'By stage'], ['Daily log', 'With photos']] },
    ],
  }),
  build({
    id: 'roofing',
    label: 'Roofing',
    company: 'Your Roofing Co.',
    customer: 'Whitfield',
    street: '418 Alder Ridge Drive',
    number: 'Job 27-0031',
    work: 'Roof replacement',
    price: 9850,
    deposit: 3000,
    costs: [['Materials', 2350], ['Labor', 1980], ['Dump and permit', 420]],
    visit: 'Inspection',
    quote: 'Proposal',
    signed: 'Signed',
    done: 'Installed',
    nextStep: 'Schedule the install',
    crew: 'Crew A',
    crewButton: 'Mark done',
    worker: 'crew',
    starts: '8:00 AM',
    day: [['8:30 AM', 'Ortiz', 'Crew B'], ['1:00 PM', 'Hale', 'Crew C']],
    others: [['Crew A · Mill Pond Rd', 'On site', 'good'], ['Crew B · Repair', 'On site', 'good'], ['Crew C · Gutters', '1:00 PM']],
    quotes: { title: 'Proposals', lines: [['Reed', 'Waiting', 'wait'], ['Shah', 'Signed', 'good'], ['Lopez', 'Waiting', 'wait']] },
    upcoming: { title: 'Claims', lines: [['Ortiz', 'Adjuster Fri', 'wait'], ['Hale', 'Approved', 'good'], ['Park', 'Supplement', 'wait']] },
    tool: { title: 'Roof measure', lines: [['Squares', '14.9'], ['Ridge', '13 ft'], ['Hips', '91 ft'], ['Pitch', '8/12']] },
    quoting: { name: 'Proposals', line: 'Priced by the square, then signed as a contract.', detail: [['Proposal', 'Thu, Mar 4'], ['Contract signed', 'Mon, Mar 8'], ['Total', '$9,850']] },
    own: [
      { name: 'Roof measure', line: 'Squares, ridge and hips traced on the aerial.', detail: [['Squares', '14.9'], ['Ridge', '13 ft'], ['Hips', '91 ft'], ['Pitch', '8/12']] },
      { name: 'Doors and claims', line: 'Door knocking map, storm hits and insurance claims.', detail: [['Canvass map', 'Pins by door'], ['Storm alerts', 'Hail and wind'], ['Claims', 'Stage and number']] },
    ],
  }),
]

export const SETUP = [
  { title: 'Custom setup', body: 'Shaped around your team, your paperwork and your handoffs before day one.' },
  { title: 'Business coaching', body: 'Optional help with costs, sales habits and cleaner operations.' },
] as const
