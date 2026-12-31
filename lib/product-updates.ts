/**
 * The ONE list of product updates on /whats-new, and who sees each. Staff only; pure and browser-safe.
 *
 * ADDING AN UPDATE = one entry at the top of PRODUCT_UPDATES: the day it went live on main, plain benefit-first words (no company
 * or customer names, no hype), the page it opens, who may open it (`for`: read it from the viewer, which is built from the app's
 * own menu, permission and feature rules in lib/product-updates-server.ts) and a small drawing with made-up sample data.
 * If the link would be refused for someone, `for` must say no.
 */

/** What the page needs to know about the person, decided on the server. */
export type UpdatesViewer = {
  /** Pages their own menu offers (lib/nav-config.ts: permissions, role and company switches already applied). */
  pages: ReadonlySet<string>
  /** setter / canvasser / inside sales / field tech: never money. */
  fieldRole: boolean
  /** Today opens for them (a crew lead with no job board is sent to My day instead). */
  opensToday: boolean
  /** A crew lead with no job board (their home is My day): never money, whatever their role is called. */
  crewOnly: boolean
  /** Leads a crew (company has crew days). */
  leadsCrew: boolean
  /** A setter at a company that knocks doors: on a phone Today sends them to the canvass app. */
  canvassToday: boolean
  canEditJobs: boolean
  /** The company has the late-job roll and roll counts (`lateRolls`). */
  rollsOn: boolean
  customerRecords: boolean
  /** The company sends quote links customers approve online (`quoteApproval`). */
  quoteLinks: boolean
  /** Their home screen offers "New quote". */
  newQuote: boolean
  /** Starter reports they may run (lib/reporting/offered.ts); empty without report access. */
  reports: ReadonlySet<string>
  canExport: boolean
}

export type UpdatePictureSpec =
  | { art: 'chart'; title: string; filters: string[]; downloads?: string[]; bars: Array<{ label: string; size: number; value: string }> }
  | { art: 'schedule'; title: string; range: string; jobs: Array<{ crew: string; label: string; from: number; days: number }> }
  | { art: 'list'; title: string; rows: Array<{ label: string; note: string; tag?: string }> }
  | { art: 'quote'; title: string; lines: Array<{ label: string; amount: string }>; total: string }
  | { art: 'week'; title: string; days: Array<{ day: string; sky: 'sun' | 'cloud' | 'rain'; note: string }> }

export type UpdateKind = 'feature' | 'improvement'

export type ProductUpdate = {
  id: string
  /** YYYY-MM-DD, the day it shipped. */
  date: string
  kind: UpdateKind
  headline: string
  sentence: string
  href: string
  linkLabel: string
  for: (v: UpdatesViewer) => boolean
  /** What `for` has to read first (lib/product-updates-server.ts): the report list, or also the builder accounts. */
  needs?: 'reports' | 'builders'
  picture: UpdatePictureSpec
}

/** Setters and crew leads never see profit, pay or money news. */
const seesMoney = (v: UpdatesViewer) => !v.fieldRole && !v.crewOnly

export const KIND_LABEL: Record<UpdateKind, string> = { feature: 'New feature', improvement: 'Improvement' }

const SCHEDULE_PICTURE: UpdatePictureSpec = {
  art: 'schedule',
  title: 'Schedule',
  range: 'This week',
  jobs: [
    { crew: 'Crew 1', label: 'Job A', from: 0, days: 3 },
    { crew: 'Crew 2', label: 'Job B', from: 1, days: 3 },
    { crew: 'Crew 3', label: 'Job C', from: 2, days: 3 },
  ],
}

/** Newest first; updates of one day show in this order. */
export const PRODUCT_UPDATES: readonly ProductUpdate[] = [
  {
    id: 'email-proposal',
    date: '2026-12-31',
    kind: 'feature',
    headline: 'Email a proposal with its PDF.',
    sentence: 'Open one and tap the email button. Replies come to you, and the deal keeps a note of who it went to.',
    href: '/opportunities',
    linkLabel: 'Open deals',
    for: (v) => !v.quoteLinks && !v.fieldRole && !v.crewOnly && v.pages.has('/opportunities'),
    picture: {
      art: 'list',
      title: 'Email proposal',
      rows: [
        { label: 'To', note: 'sam@example.com' },
        { label: 'Attached PDF', note: 'P-1001_Sam_Sample.pdf' },
      ],
    },
  },
  {
    id: 'roll-late-job',
    date: '2026-12-31',
    kind: 'improvement',
    headline: 'Roll a late job from its own page, and see how many times each job was rolled.',
    sentence: 'A job whose crew day passed has a Roll button at the top. Tap "Rolled" to see when, why and who.',
    href: '/ops',
    linkLabel: 'Open jobs',
    for: (v) => v.rollsOn && v.canEditJobs && v.pages.has('/ops'),
    picture: {
      art: 'list',
      title: 'Jobs',
      rows: [
        { label: 'Job A', note: 'Roll to Fri, Jan 1' },
        { label: 'Job B', note: 'Crew Mon, Jan 4', tag: 'Rolled 3×' },
      ],
    },
  },
  {
    id: 'reports-layout',
    date: '2026-12-28',
    kind: 'feature',
    headline: 'Take any report with you.',
    sentence: 'Reports have a cleaner layout. Open a report to download it to Excel or CSV.',
    href: '/reports',
    linkLabel: 'Explore reports',
    for: (v) => !v.fieldRole && v.pages.has('/reports') && v.canExport,
    needs: 'reports',
    // Job counts, not dollars: report access does not always include money.
    picture: {
      art: 'chart',
      title: 'Jobs finished',
      filters: ['Last 90 days', 'All crews'],
      downloads: ['Excel', 'CSV'],
      bars: [
        { label: 'October', size: 55, value: '22' },
        { label: 'November', size: 70, value: '28' },
        { label: 'December', size: 100, value: '40' },
      ],
    },
  },
  {
    id: 'schedule-clearer',
    date: '2026-12-28',
    kind: 'improvement',
    headline: 'A clearer view of your schedule.',
    sentence: 'Wider day columns, with Map and Call one tap away.',
    href: '/ops/schedule',
    linkLabel: 'Open schedule',
    for: (v) => v.pages.has('/ops/schedule'),
    picture: SCHEDULE_PICTURE,
  },
  {
    id: 'profit-by-builder',
    date: '2026-12-27',
    kind: 'feature',
    headline: 'Know which builders are making you money.',
    sentence: 'See profit by builder, then tap in to each development and job.',
    href: '/reports/explore?template=profit-by-builder',
    linkLabel: 'Explore reports',
    for: (v) => seesMoney(v) && v.pages.has('/reports') && v.reports.has('profit-by-builder'),
    needs: 'builders',
    picture: {
      art: 'chart',
      title: 'Profit by builder',
      filters: ['Last 90 days', 'All builders'],
      bars: [
        { label: 'Builder A', size: 100, value: '$62,400' },
        { label: 'Builder B', size: 58, value: '$36,100' },
        { label: 'Builder C', size: 38, value: '$23,800' },
      ],
    },
  },
  {
    id: 'quote-builder',
    date: '2026-12-27',
    kind: 'improvement',
    headline: 'Build a quote and see what your customer will see.',
    sentence: 'On a computer, a live preview sits beside your lines, and you can add lines from the keyboard.',
    href: '/proposals/builder',
    linkLabel: 'Start a quote',
    for: (v) => v.newQuote,
    picture: {
      art: 'quote',
      title: 'New quote',
      lines: [
        { label: 'Sample item', amount: '$1,200' },
        { label: 'Sample labor', amount: '$800' },
      ],
      total: '$2,000',
    },
  },
  {
    id: 'customer-file',
    date: '2026-12-27',
    kind: 'improvement',
    headline: 'Everything for a customer in one place.',
    sentence: 'One list of their work and paperwork, with the next step on top.',
    href: '/customers',
    linkLabel: 'Open customers',
    for: (v) => v.pages.has('/customers') && v.customerRecords,
    picture: {
      art: 'list',
      title: 'Sample Customer',
      rows: [
        { label: 'Next step', note: 'Book a visit', tag: 'To do' },
        { label: 'Job A', note: 'Scheduled Tuesday' },
        { label: 'Agreement', note: 'Signed' },
      ],
    },
  },
  {
    id: 'pay-at-a-glance',
    date: '2026-12-26',
    kind: 'improvement',
    headline: 'See your next paycheck before it lands.',
    sentence: 'My pay shows This week, Coming and Paid.',
    href: '/my-pay',
    linkLabel: 'Open My pay',
    for: (v) => seesMoney(v) && v.pages.has('/my-pay'),
    picture: {
      art: 'list',
      title: 'My pay',
      rows: [
        { label: 'This week', note: '$1,850' },
        { label: 'Coming', note: 'about $2,400' },
        { label: 'Paid', note: '$1,620' },
      ],
    },
  },
  {
    id: 'weather-schedule',
    date: '2026-12-24',
    kind: 'feature',
    headline: 'Spot bad weather before you send a crew.',
    sentence: 'The week view shows the forecast for the next 7 days.',
    href: '/ops/schedule',
    linkLabel: 'Check the week',
    for: (v) => v.pages.has('/ops/schedule'),
    picture: {
      art: 'week',
      title: 'This week',
      days: [
        { day: 'Mon', sky: 'sun', note: 'Clear' },
        { day: 'Tue', sky: 'cloud', note: 'Cold' },
        { day: 'Wed', sky: 'rain', note: 'Wet' },
        { day: 'Thu', sky: 'sun', note: 'Clear' },
      ],
    },
  },
  {
    id: 'today-short',
    date: '2026-12-24',
    kind: 'improvement',
    headline: 'Today shows what needs you now.',
    sentence: 'Tap an item to land on the exact spot, highlighted until it is fixed.',
    href: '/today',
    linkLabel: 'Open Today',
    for: (v) => v.opensToday,
    picture: {
      art: 'list',
      title: 'Today',
      rows: [
        { label: 'Call back', note: 'Sample Person', tag: 'Now' },
        { label: 'Confirm a time', note: 'Alex Example', tag: 'Today' },
        { label: 'Send a reply', note: 'Jamie Demo' },
      ],
    },
  },
  {
    id: 'schedule-drag',
    date: '2026-12-23',
    kind: 'feature',
    headline: 'Move a job by dragging it.',
    sentence: 'On a computer, drag it to another day or crew. On a phone, tap it and pick where it goes.',
    href: '/ops/schedule',
    linkLabel: 'Open schedule',
    for: (v) => v.pages.has('/ops/schedule') && v.canEditJobs,
    picture: SCHEDULE_PICTURE,
  },
  {
    id: 'team-directory',
    date: '2026-12-23',
    kind: 'feature',
    headline: 'Find anyone on your team in seconds.',
    sentence: 'The Directory lists phone numbers and crews, and shows who is working today.',
    href: '/team',
    linkLabel: 'Open Directory',
    for: (v) => v.pages.has('/team'),
    picture: {
      art: 'list',
      title: 'Directory',
      rows: [
        { label: 'Alex Sample', note: 'Crew 1', tag: 'Call' },
        { label: 'Jamie Example', note: 'Office', tag: 'Call' },
        { label: 'Sam Demo', note: 'Crew 2', tag: 'Call' },
      ],
    },
  },
  {
    id: 'pin-follow-up',
    date: '2026-12-21',
    kind: 'feature',
    headline: 'Never forget to go back to a door.',
    sentence: 'Set a timed follow-up on a pin. It goes to your Tasks, and your calendar if it\u2019s connected.',
    href: '/canvass',
    linkLabel: 'Open Canvass', // roofing-ok: shown only with the canvassing switch on (for: pages has /canvass)
    for: (v) => v.pages.has('/canvass'),
    picture: {
      art: 'list',
      title: 'Follow-ups',
      rows: [
        { label: '12 Sample Street', note: 'Today, 5:30 PM', tag: 'Go back' },
        { label: '40 Example Lane', note: 'Friday, 10:00 AM' },
      ],
    },
  },
  {
    id: 'crew-day-offline',
    date: '2026-12-20',
    kind: 'feature',
    headline: 'Your crew day keeps working with no signal.',
    sentence: 'Taps and photos are saved on the phone and sent when the signal is back.',
    href: '/my-day',
    linkLabel: 'Open My day',
    for: (v) => v.leadsCrew,
    picture: {
      art: 'list',
      title: 'My day',
      rows: [
        { label: 'Stop 1', note: 'Saved on this phone', tag: 'Done' },
        { label: 'Stop 2', note: '2 photos waiting to send' },
      ],
    },
  },
]

export const UPDATE_TABS = [
  { key: 'all', label: 'All updates', empty: 'No updates to show yet.' },
  { key: 'features', label: 'New features', empty: 'No new features to show yet.' },
  { key: 'improvements', label: 'Improvements', empty: 'No improvements to show yet.' },
] as const
export type UpdateTab = (typeof UPDATE_TABS)[number]['key']

export function updateTabFrom(value: unknown): UpdateTab {
  return value === 'features' || value === 'improvements' ? value : 'all'
}

export function tabHref(tab: UpdateTab, older = false, base = '/whats-new'): string {
  const q = [tab === 'all' ? '' : `show=${tab}`, older ? 'older=1' : ''].filter(Boolean).join('&')
  return q ? `${base}?${q}` : base
}

/** What this person sees, newest first (same day keeps the list's order). */
export function updatesFor(viewer: UpdatesViewer, list: readonly ProductUpdate[] = PRODUCT_UPDATES): ProductUpdate[] {
  return list.filter((u) => u.for(viewer)).sort((a, b) => b.date.localeCompare(a.date))
}

export function updatesOnTab(updates: readonly ProductUpdate[], tab: UpdateTab): ProductUpdate[] {
  if (tab === 'all') return [...updates]
  const kind: UpdateKind = tab === 'features' ? 'feature' : 'improvement'
  return updates.filter((u) => u.kind === kind)
}

/** How many show before "Show older". */
export const FIRST_UPDATES = 6

/**
 * "Seen" marker: the newest day in the list and the ids of that day, as they stood when the person opened What's new
 * (`2026-12-28|reports-layout,schedule-clearer`). Kept in one cookie the server sets (app/api/whats-new/latest).
 */
export function listMarker(list: readonly ProductUpdate[] = PRODUCT_UPDATES): string {
  const day = list.reduce((d, u) => (u.date > d ? u.date : d), '')
  return `${day}|${list.filter((u) => u.date === day).map((u) => u.id).join(',')}`
}

/** Entries added since `seen` (newest first): a later day, or an id the newest day did not have yet. No marker = all. */
export function unseenUpdates(seen: string | null | undefined, list: readonly ProductUpdate[] = PRODUCT_UPDATES): ProductUpdate[] {
  const sorted = [...list].sort((a, b) => b.date.localeCompare(a.date))
  const [day, ids] = String(seen ?? '').split('|')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return sorted
  const had = new Set((ids ?? '').split(','))
  return sorted.filter((u) => u.date > day || (u.date === day && !had.has(u.id)))
}

/** The cookie holding one person's marker. */
export const seenCookieName = (userId: string) => `capitol_wn_${userId}`
