/**
 * Industry profiles — the template layer between the core app and a company's own settings (Nathan's per-business
 * customization decision, 2026-11-10: core → INDUSTRY PROFILE → company settings → roles/people).
 *
 * Pure data, client-safe. A profile only supplies DEFAULTS: anything the company saved itself wins (feature switches in
 * `settings.features`, its own trades in `org_trades`). The one reader is `lib/org-profile.ts` (`resolveOrgProfile`);
 * nothing else reads these definitions directly except `resolveOrgFeatures` (feature defaults) and the switch planner.
 *
 * `roofing` IS the app as it was before profiles existed: every field here equals today's words, order and lists, and an
 * org with no `settings.profile` resolves to it — so the original company's screens are byte-identical (test-locked in
 * lib/__tests__/industry-profiles.test.ts).
 *
 * VERSIONING: bump a profile's `version` whenever its definition changes. A company stores `{ id, version }` of what it
 * applied; defaults always come from the current definition, the stored version only says what the owner last saw.
 */
import type { ScheduleTemplate } from '@/lib/job-schedule'
import type { OrgFeature } from '@/lib/org-features'
import type { OrgTradeSeed } from '@/lib/org-trades-admin'
import {
  EXTERIOR_CLEANING_PROPOSAL_CONTENT,
  HOME_BUILDER_PROPOSAL_CONTENT,
  LAWN_LANDSCAPE_PROPOSAL_CONTENT,
  ROOFING_PROPOSAL_CONTENT,
  SERVICE_TRADES_PROPOSAL_CONTENT,
  type ProposalContentDefaults,
} from '@/lib/industry-profiles-proposal'
import { PRICE_SHEET_UNITS, PROFILE_ONLY_UNITS, SERVICE_UNIT_MIGRATION } from '@/lib/price-list'

export const INDUSTRY_PROFILE_IDS = ['roofing', 'lawn_landscape', 'exterior_cleaning', 'home_builder', 'service_trades'] as const
export type IndustryProfileId = (typeof INDUSTRY_PROFILE_IDS)[number]
export const DEFAULT_INDUSTRY_PROFILE: IndustryProfileId = 'roofing'

export function isIndustryProfileId(v: unknown): v is IndustryProfileId {
  return typeof v === 'string' && (INDUSTRY_PROFILE_IDS as readonly string[]).includes(v)
}

/**
 * The words a profile can change. Small on purpose (not i18n): each key is used where it is listed.
 * - job / jobs: customer file Job tab, Nav "Jobs" section
 * - visit / visits: recurring + one-off service visits (Schedule tab, "New visit"); lawn says "Service visit" / "Service" (Nathan, 2026-12-19)
 * - jobBoard: Nav link to /ops · productionBoard: the /ops page heading
 * - inspection / proposal / install / installed: customer file progress steps + "Next:" button
 * - sub: one entry on that list ("Add Sub-Contractor", "Edit Sub-Contractor")
 * - leadName: the name field label on the New Lead form (roofing: "Homeowner Name")
 * - subs: Settings → Subcontractors + the /admin/subs heading. Roofing never says "Crews" here (crews = the per-trade
 *   crews on a job). Lawn says "Crews & subcontractors" (Nathan, 2026-11-30): its own crews live on this list.
 * - agreement: the company's name for its main signed agreement (agreement_type 'installation'): PDF, signing page, emails,
 *   envelope, change-order wording, staff labels. The one key a COMPANY may set for itself (Settings → Quotes & signing →
 *   Agreement name, `settings.terms.agreement`, lib/org-profile.ts); no profile sets it (Nathan, 2026-12-23: Precision calls
 *   theirs "Contractor Agreement"). A signed document keeps the name its envelope froze (lib/signing/envelope.ts).
 */
export const TERM_KEYS = ['job', 'jobs', 'jobBoard', 'productionBoard', 'visit', 'visits', 'inspection', 'proposal', 'install', 'installed', 'subs', 'sub', 'leadName', 'addOn', 'addOns', 'proposalSettings', 'subLabel', 'customerLabel', 'agreement'] as const
export type TermKey = (typeof TERM_KEYS)[number]
export type Terms = Record<TermKey, string>

/** What each word is, for the profile switch screen ("now → after"). */
export const TERM_LABELS: Readonly<Record<TermKey, string>> = Object.freeze({
  job: 'A job',
  jobs: 'Jobs menu',
  jobBoard: 'Job board link',
  productionBoard: 'Job board heading',
  visit: 'One recurring or one-off visit ("New visit")',
  visits: 'Visits (Schedule tab, lists, Today tile)',
  inspection: 'Inspection step',
  proposal: 'Proposal step',
  install: 'Install step',
  installed: 'Installed step',
  subs: 'Subcontractors (Settings)',
  sub: 'One subcontractor (Add button on Settings → Subcontractors)',
  leadName: 'Name on the New Lead form',
  addOn: 'One price-book item (roofing keeps "Adder": "Is adder", Add New Adder)',
  addOns: 'Price-book items (tab and list; roofing keeps "Adders")',
  proposalSettings: 'Quotes & price book settings heading',
  subLabel: 'Assigned crew on a job card ("Sub: …")',
  customerLabel: 'Customer box on the job run sheet PDF (roofing keeps "Homeowner")',
  agreement: 'The main signed agreement (PDF, signing page, emails, staff screens); the company can rename it in Settings',
})

/**
 * The Appointments menu entry / page title in the company's visit word. Roofing's word is "Inspection", which keeps the
 * name "Appointments" exactly; any other word is pluralised ("Estimate visit" -> "Estimate visits").
 */
export function appointmentsWord(inspection: string | undefined): string {
  return !inspection || inspection === 'Inspection' ? 'Appointments' : `${inspection}s`
}

/** Today's words (= the roofing profile). Every other profile starts from these. */
export const BASE_TERMS: Readonly<Terms> = Object.freeze({
  job: 'Job',
  jobs: 'Jobs',
  jobBoard: 'Job Board',
  productionBoard: 'Production Board',
  visit: 'Visit',
  visits: 'Visits',
  inspection: 'Inspection',
  proposal: 'Proposal',
  install: 'Install',
  installed: 'Installed',
  subs: 'Subcontractors',
  sub: 'Sub-Contractor',
  leadName: 'Homeowner Name',
  addOn: 'Adder',
  addOns: 'Adders',
  proposalSettings: 'Proposal Settings',
  subLabel: 'Sub',
  customerLabel: 'Homeowner',
  agreement: 'Installation Agreement',
})

/**
 * Job run sheet PDF foot: the photo checklist and the third sign-off field. Roofing (and no profile) keeps today's text
 * exactly; every other profile gets this short generic list. Keyed by "roofing" vs "other" (read with roofingOr).
 */
export const RUN_SHEET_FOOT: Readonly<Record<'roofing' | 'other', { photoChecklist: readonly string[]; signoffLabel: string; prepLabel: string }>> = Object.freeze({
  roofing: Object.freeze({
    photoChecklist: Object.freeze([
      'Before / all elevations',
      'Decking after tear-off',
      'Underlayment + I&W',
      'Flashings + pipe boots',
      'Ridge / hip cap',
      'After / all elevations',
      'Yard + gutters cleaned',
      'Magnet sweep done',
    ]),
    signoffLabel: 'Squares installed',
    prepLabel: 'Tear-off, layers & decking',
  }),
  other: Object.freeze({
    photoChecklist: Object.freeze(['Before photos', 'After photos', 'Work area cleaned up', 'Customer walkthrough done']),
    signoffLabel: 'Hours on site',
    prepLabel: 'Site prep & conditions',
  }),
})

/** Job packet PDF photo checklist: the roof shots only on a job with roof work (`loadJobRoofWork`). */
export function jobPacketPhotoChecklist(roofWork: boolean): string[] {
  const roofShots = roofWork ? ['Slope detail 1', 'Slope detail 2', 'Flashing details', 'Pipe boots'] : []
  return ['Front of house', 'Back of house', 'Left side', 'Right side', ...roofShots, 'Cleanup complete']
}

/** Header words that follow the profile: the default (roofing) profile keeps "Install Schedule" / "Manage Subs" exactly. Pure. */
export function scheduleTitle(terms: Pick<Terms, 'install'>): string {
  return `${terms.install} Schedule`
}
export function manageSubsLabel(terms: Pick<Terms, 'subs'>): string {
  return terms.subs === BASE_TERMS.subs ? 'Manage Subs' : terms.subs
}

export type NavSectionId = 'today' | 'dashboard' | 'pipeline' | 'jobs' | 'customers' | 'money' | 'reports' | 'sisu' | 'quotes' | 'equipment' | 'team'
/**
 * Today's section order (lib/nav-config.ts NAV_SECTIONS). 'quotes' is the one opt-in section: a profile that lists it in
 * its order gets Quotes as a main-menu item (and loses the Pipeline sub-item); roofing does not list it, so it never shows.
 */
export const BASE_NAV_ORDER: readonly NavSectionId[] = ['today', 'dashboard', 'pipeline', 'jobs', 'customers', 'money', 'reports', 'sisu']

/**
 * Today screen cards. A card is a queue id produced by the loaders in lib/today.ts. `planned` cards belong to features
 * not built yet: they are listed so the profile says what it wants, and are never shown until a loader produces them.
 */
export type TodayProfile = {
  /** Card ids first, in this order; any other card keeps its loader order after them. Empty = loader order. */
  order: readonly string[]
  /** Card ids never shown for this profile. */
  hidden: readonly string[]
  /**
   * Card title or empty-state text by today's (roofing) wording — exact text match (lib/today.ts; parity-tested).
   * Row titles "Job 26-0012" and "install <date>" facts follow the profile's words (applyTodayProfile).
   */
  texts: Readonly<Record<string, string>>
  /** Wanted cards with no loader yet (shown nowhere; documented for the build list). */
  planned: ReadonlyArray<{ id: string; title: string; needs: string }>
  /**
   * The "This week" number tiles an owner sees, by key (app/today/page.tsx knows how to fill each). Left out = today's
   * roofing tiles (Sits / Sales / Inspections set / Appointments), exactly as before.
   */
  ownerTiles?: readonly TodayTileKey[]
  /** The owner's "All clear" sentence. Left out = the roofing wording on the Today page. */
  allClear?: string
}

/** Owner tiles a profile can ask for on Today; each is filled from an existing loader (lib/today.ts, the reporting layer). */
export const TODAY_TILE_KEYS = ['visits-left-today', 'unpaid-invoices', 'billed-week'] as const
export type TodayTileKey = (typeof TODAY_TILE_KEYS)[number]

/**
 * The Reports overview (app/reports/page.tsx): which KPI numbers and which starter report cards, by key. Left out = the
 * page's own roofing row and cards, exactly as before. Keys are the page's (`KPI_DEFS`) and lib/reporting/templates.ts keys.
 */
export type ReportsOverviewProfile = { kpis: readonly string[]; tiles: readonly string[] }

/** A price book unit choice for add-ons (`pricebook_items.unit`, DB enum `unit`). */
export type PricebookUnit = { value: string; label: string }
/** A unit a main service type (`roofing_types.pricing_unit`, Settings → Pricing) can be priced in. */
export type ServiceTypeUnit = { value: string; label: string; desc: string }
export type PricebookProfile = {
  /**
   * Units for main service types on Settings → Pricing, in order. These are priced off the roof measurement in the
   * proposal builder (squares × rate; sq ft ×100), so only the roof-measured units belong here; a profile with none
   * prices its services as price book items instead (the Pricing page says so).
   */
  serviceTypeUnits: readonly ServiceTypeUnit[]
  /** Add-on categories (`pricebook_items.adder_category`, free text). */
  adderCategories: readonly string[]
  /** Unit choices for a fixed-price add-on, in order. Roof-square units are still hidden when squaresPricing is off. */
  units: readonly PricebookUnit[]
}

export type IndustryProfile = {
  id: IndustryProfileId
  version: number
  label: string
  description: string
  /** What the company does, as the AI helpers' prompts describe it; left out = `description`. */
  aiContext?: string
  /** Feature switch defaults; a key left out = the feature's own default (`featureDefaultOn`, lib/org-features.ts). The company's own saved switch always wins. */
  features: Readonly<Partial<Record<OrgFeature, boolean>>>
  /** Starting trades (null = the standard list, lib/org-trades.ts DEFAULT_ORG_TRADES). */
  trades: readonly OrgTradeSeed[] | null
  /** Only the words that differ from BASE_TERMS. */
  terms: Readonly<Partial<Terms>>
  /** phoneTabs: the phone bottom bar's tabs, in order (4 slots; unavailable ones are skipped and the next sections in `order` fill in). Missing = the first four sections of `order`. */
  nav: { order: readonly NavSectionId[]; hidden: readonly string[]; phoneTabs?: readonly NavSectionId[] }
  today: TodayProfile
  pricebook: PricebookProfile
  /** Report template keys offered on Reports (lib/reporting/templates.ts); null = all of them. */
  starterReports: readonly string[] | null
  /** The Reports overview row and cards; left out = today's roofing overview. */
  reportsOverview?: ReportsOverviewProfile
  /** `MANUAL_LEAD_SOURCES` values this profile never offers when a person picks a lead source by hand; left out = all of them (roofing). */
  hiddenLeadSources?: readonly string[]
  /**
   * Settings entries (lib/settings-registry.ts, by href) with their own description for this profile — roofing-shaped
   * words ("Price per square", "Ventilation, gutters, skylights") replaced. Left out = the registry's own text (roofing).
   */
  /**
   * Inspection/estimate-visit outcome wording by outcome id (lib/inspection-outcomes.ts). Ids and behavior never change; only
   * the label/description a person reads. Applies when the company has not saved its own list. Left out = the built-in words.
   */
  outcomeText?: Readonly<Record<string, { label?: string; description?: string }>>
  /** Canvass disposition labels by disposition id (door-knocking companies only). Left out = the built-in words. */
  dispositionText?: Readonly<Record<string, string>>
  /** Settings hub entries (by href) this profile never shows. Left out = none (roofing). */
  settingsHidden?: readonly string[]
  settingsText?: Readonly<Record<string, string>>
  /**
   * The estimate / site-visit appointment type a service company starts with (`appointment_types` row, category 'inspection',
   * so the existing scheduling flow offers it). Add-only: created on switch / seed when no type of that name exists, never
   * renamed or removed. Left out = none (roofing keeps its own inspection types).
   */
  siteVisitType?: { name: string; description: string; durationMinutes: number }
  /** Schedule stage templates a job can start from (project tools, lib/job-schedule.ts). Left out = none. */
  scheduleTemplates?: readonly ScheduleTemplate[]
  /** The words on the customer proposal PDF's cover, process and why-us pages (lib/industry-profiles-proposal.ts). Left out = neutral text. */
  proposalContent?: ProposalContentDefaults
  /**
   * The dashboard's STARTING cards (lib/dashboard-cards.ts keys, in order). Left out or `cards: null` = the classic field-sales
   * dashboard exactly as it was (roofing, and every profile that has not asked for cards). A company's own saved list
   * (`settings.dashboardCards`) always wins; "reset" returns to this list. Keys with no data source yet are listed on purpose
   * (the owner-approved list): they are skipped until a source exists.
   */
  dashboard?: { cards: readonly string[] | null }
  /**
   * 'optional' = a crew's part of a job needs no photos to be done (one optional "work done" photo instead). Left out = the four
   * walk-around photos. The company's own setting wins (`orgs.settings.afterPhotos.jobs`, lib/after-photos.ts).
   */
  jobPhotos?: 'optional'
}

/** Today's add-on units, in the order the add-on form shows them (app/admin/pricing/PriceBookPanel.tsx). */
const BASE_UNITS: readonly PricebookUnit[] = [
  { value: 'each', label: 'Each' },
  { value: 'lf', label: 'Linear Foot' },
  { value: 'square', label: 'Square (roof)' },
  { value: 'per_sqft', label: 'Per sq ft (manual quantity)' },
  { value: 'sqft', label: 'Sq ft (from roof — auto)' },
  { value: 'job', label: 'Per Job' },
]
/** Units that need a migration (DB enum `unit`) are defined once in lib/price-list.ts; re-exported for the profile tests. */
export { PROFILE_ONLY_UNITS, PRICE_SHEET_UNITS }

/**
 * Pure: a pricebook_items save error caused by a service unit the database doesn't have yet (migration 202611100090 not
 * applied) → a message an owner can act on; anything else → null (the caller reports its usual error).
 */
export function serviceUnitNotReadyMessage(error: { code?: string; message?: string } | null | undefined, unit: unknown): string | null {
  const migration = typeof unit === 'string' ? SERVICE_UNIT_MIGRATION[unit] : undefined
  if (!error || !migration) return null
  const enumError = error.code === '22P02' || /invalid input value for enum/i.test(error.message ?? '')
  return enumError ? `Pricing “per ${unit}” needs a database update (migration ${migration}) that hasn’t been applied yet. Use “Each” for now, or ask your administrator to apply it.` : null
}

const NO_TODAY: TodayProfile = { order: [], hidden: [], texts: {}, planned: [] }

const roofing: IndustryProfile = {
  id: 'roofing',
  proposalContent: ROOFING_PROPOSAL_CONTENT,
  version: 1,
  label: 'Roofing',
  aiContext: 'residential storm/insurance roofing',
  description: 'Storm and retail roofing: door knocking, inspections, insurance claims, roof measuring and squares pricing.',
  features: {},
  trades: null,
  terms: {},
  nav: { order: BASE_NAV_ORDER, hidden: [] },
  today: NO_TODAY,
  pricebook: {
    // Settings → Pricing's old three choices, same words and order.
    serviceTypeUnits: [
      { value: 'square', label: 'Per Square', desc: '100 sq ft' },
      { value: 'sqft', label: 'Per Sq Ft', desc: 'square foot' },
      { value: 'lf', label: 'Per Linear Ft', desc: 'linear foot' },
    ],
    adderCategories: ['Ventilation', 'Gutters', 'Skylights', 'Chimney', 'Decking', 'Flashing', 'Other'],
    units: BASE_UNITS,
  },
  starterReports: null,
}

/** Off for every non-roofing profile: roof-only features. */
const ROOF_ONLY_OFF = { insurance: false, roofMeasure: false, stormAlerts: false, squaresPricing: false, canvassRoofAge: false, canvassWeather: false, canvassSolar: false } as const

/** Reports that make sense without door knocking or setters. */
const SERVICE_REPORTS = [
  'sales-by-month',
  'sales-by-source',
  'leads-by-source',
  'pipeline-by-stage',
  'appointments-by-type',
  'payments-by-month',
  'revenue-by-month',
  'revenue-by-service',
  'ar-aging',
  'jobs-by-status',
  'profit-by-job',
  'profit-by-builder',
  'profit-by-customer',
  'profit-by-month',
  'profit-by-division',
  'profit-by-division-and-code',
  'cost-overruns',
  'costs-by-type',
  'payroll-by-week',
  'payroll-by-person',
] as const

/** Service companies' Reports overview: money first (billed and collected side by side), then new leads. */
const SERVICE_REPORTS_OVERVIEW: ReportsOverviewProfile = {
  kpis: ['billed', 'collected', 'balance', 'new-leads'],
  tiles: ['revenue-by-month', 'revenue-by-service', 'ar-aging', 'leads-by-source', 'pipeline-by-stage'],
}
/** Service companies' Today owner tiles. */
const SERVICE_OWNER_TILES: readonly TodayTileKey[] = ['visits-left-today', 'unpaid-invoices', 'billed-week']

/**
 * Service companies' starting dashboard cards. ONE list; each person sees the cards of their role (lib/dashboard-cards.ts
 * `audience`): owner (money, recurring, work, sales, leaderboards), office (today's problems), sales (my quotes and goal),
 * crew (my day), billing (unpaid by age, unbilled, QuickBooks), and the off-season set, which replaces the weekly work cards
 * while the calendar is quiet. No doors, contacts, inspections, sits or closer wording.
 */
const SERVICE_DASHBOARD_CARDS: readonly string[] = [
  'billed-week', 'collected-week', 'unpaid-overdue', 'revenue-per-crew-hour',
  'mrr', 'active-plans', 'new-plans-month', 'cancellations-month',
  'visits-done-week', 'visits-skipped-week', 'visits-moved-week',
  'quotes-sent-week', 'quotes-won-week', 'win-rate', 'won-vs-lost', 'dollars-sold-week', 'my-quotes-out',
  'salespeople', 'crews',
  'office-crews-today',
  'my-sales-goal',
  'my-visits-left', 'my-hours-today',
  'ar-aging', 'unbilled-visits', 'qb-problems',
  'renewals-open', 'next-season-plans', 'offseason-unpaid',
]

/** Project-work companies (grading, site work, building): the same roles, with the Projects section for the owner. */
const PROJECT_DASHBOARD_CARDS: readonly string[] = [
  'billed-week', 'collected-week', 'unpaid-overdue',
  'projects-backlog', 'projects-active', 'projects-cost-vs-estimate', 'job-hours', 'change-orders-month', 'cancellations-month',
  'quotes-sent-week', 'quotes-won-week', 'win-rate', 'won-vs-lost', 'dollars-sold-week', 'my-quotes-out', 'salespeople',
  'my-sales-goal',
  'ar-aging', 'qb-problems',
]

/** Service companies: Leads (Pipeline) → Customers → Jobs → Money (Billing = Ready to bill / request payment). */
const SERVICE_NAV_ORDER: readonly NavSectionId[] = ['today', 'dashboard', 'pipeline', 'quotes', 'customers', 'jobs', 'money', 'reports', 'sisu']
/** Owner decision 2026-12-19: phone bottom bar = Today / Quotes / Customers / Work; Pipeline and the rest sit under More. */
const SERVICE_PHONE_TABS: readonly NavSectionId[] = ['today', 'quotes', 'customers', 'jobs']
// '/opportunities': a service company's deals live in the Customer File (Leads and old deal links open it), so the list is not a menu entry (Nathan, 2026-11-23).
const SERVICE_NAV_HIDDEN = ['/inside-sales', '/ops/checkups', '/projects', '/opportunities']

/**
 * The legacy `crews` screen (roofing crew types, job calendar colors) is roofing-only. Every other profile has ONE crew
 * list: Settings → Subcontractors (`sub_contractors`, incl. "Our own crew"), which plans, visits, projects and the time clock read.
 */
const LEGACY_CREWS_SCREEN = '/admin/crews'

/**
 * Lawn: Settings entries that only make sense with door knocking, closers, lender financing or the Sisu setter program.
 * A hidden entry leaves the Settings hub only; the page keeps its own permission gate. (Cleaning keeps door knocking.)
 */
const LAWN_SETTINGS_HIDDEN = [
  '/admin/print-kit',
  '/admin/door-drop',
  '/admin/inspection-feedback',
  '/admin/financing-programs',
  '/admin/sisu/incentives',
  '/admin/s/jobs#checkups',
  LEGACY_CREWS_SCREEN,
]

const lawnLandscape: IndustryProfile = {
  id: 'lawn_landscape',
  siteVisitType: { name: 'Estimate Visit', description: 'On-site visit to look at the property and give a quote', durationMinutes: 45 },
  proposalContent: LAWN_LANDSCAPE_PROPOSAL_CONTENT,
  version: 14,
  label: 'Lawn & landscape',
  description: 'Recurring lawn maintenance, landscape projects, land work, clean-ups and soft washing.',
  features: { canvassing: false, incentives: false, tradePapers: false, servicePlans: true, timeTracking: true, hourlyBilling: true, customerMessages: true, customerPortal: true, quoteApproval: true, areaMeasure: true, materialOrdering: false, aiTasks: false, ...ROOF_ONLY_OFF },
  trades: [
    { label: 'Lawn care', matchKeywords: ['\\blawn', 'mow', 'edging', 'fertiliz'] },
    { label: 'Landscaping', matchKeywords: ['landscap', 'mulch', 'sod\\b', 'plant', 'shrub', 'hardscape', 'paver'] },
    { label: 'Tractor / land work', matchKeywords: ['tractor', 'grading', 'land clear', 'bush ?hog', 'brush'] },
    { label: 'Clean-up', matchKeywords: ['clean-?up', 'debris', 'haul'] },
    { label: 'Soft wash / pressure washing', matchKeywords: ['soft ?wash', 'pressure ?wash', 'power ?wash'] },
  ],
  terms: {
    subs: 'Crews & subcontractors',
    sub: 'Crew or sub',
    leadName: 'Customer / company name',
    job: 'Project',
    jobs: 'Projects',
    jobBoard: 'Project board',
    productionBoard: 'Project board',
    visit: 'Service visit',
    visits: 'Service visits',
    inspection: 'Estimate visit',
    proposal: 'Quote',
    install: 'Work',
    installed: 'Done',
    addOn: 'Item',
    addOns: 'Items',
    proposalSettings: 'Quotes & price book',
    subLabel: 'Crew',
    customerLabel: 'Customer',
  },
  // Referral partners stay on (Nathan, 2026-11-19): lawn companies track builders, property managers and agents too.
  nav: { order: SERVICE_NAV_ORDER, hidden: SERVICE_NAV_HIDDEN, phoneTabs: SERVICE_PHONE_TABS },
  settingsHidden: LAWN_SETTINGS_HIDDEN,
  outcomeText: {
    no_problems_found: { label: 'Nothing needed', description: 'The property looked fine; no work needed' },
    needs_repair: { label: 'Small job', description: 'A small fix, not a full project' },
  },
  dispositionText: { bad_roof: 'Not a fit (no contact)' },
  settingsText: {
    '/admin/pricing?tab=price-book': 'Price book items, price visibility, quote templates and service prices',
    '/admin/scheduling': 'Who takes estimate visits and your calendar settings',
    '/admin/teams': 'Groups of people in your company',
    '/admin/regions': 'The areas your company works in',
    '/admin/email-blasts': 'Who gets sale and payment emails, and the owner morning update',
    '/admin/subs': 'Your own crews and outside subs: members, phone links and calendar sharing',
    '/admin/time': 'Crew time for the pay week; who clocks in is set on each crew under Crews & subcontractors',
  },
  today: {
    order: ['todays-visits', 'skipped-visits', 'leads-waiting', 'unsigned-proposals', 'jobs-to-schedule', 'unscheduled-jobs', 'overdue-installs', 'door-collections', 'unpaid-invoices', 'awaiting-payment', 'today-appointments', 'outcomes-to-log', 'no-outcome'],
    hidden: [],
    texts: {
      'Proposals waiting for a signature': 'Quotes awaiting approval',
      'Proposals waiting over a week, still unsigned': 'Quotes waiting over a week',
      'Jobs to schedule': 'Projects to schedule',
      'Sold jobs with no install date': 'Approved projects with no date',
      'Installs past their date and not started': 'Projects past their date, not started',
      'Finished, waiting on payment': 'Finished, not paid yet',
      "Today's appointments": "Today's estimate visits",
      'Appointments with no outcome logged': 'Estimate visits with no outcome logged',
      'Nothing waiting on a customer.': 'No quotes waiting on a customer.',
      'No more appointments today.': 'No more estimate visits today.',
      'Every past appointment has an outcome.': 'Every past estimate visit has an outcome.',
      'Every sold job has an install date.': 'Every approved project has a date.',
      'Materials are ordered on every open job.': 'Materials are ordered on every open project.',
    },
    planned: [],
    ownerTiles: SERVICE_OWNER_TILES,
    allClear: 'No exceptions: every visit has an outcome, every plan has a next visit, nothing is stuck.',
  },
  pricebook: {
    serviceTypeUnits: [],
    adderCategories: ['Lawn care', 'Landscaping', 'Tractor / land work', 'Clean-up', 'Soft wash / pressure washing', 'Materials', 'Other'],
    units: [
      { value: 'visit', label: 'Per visit' },
      { value: 'month', label: 'Per month' },
      { value: 'lot', label: 'Per lot' },
      { value: 'home', label: 'Per home' },
      { value: 'package', label: 'Per package' },
      { value: 'pallet', label: 'Per pallet' },
      { value: 'load', label: 'Per load' },
      { value: 'yard', label: 'Per cubic yard' },
      { value: 'service', label: 'Per service' },
      { value: 'per_sqft', label: 'Per sq ft' },
      { value: 'lf', label: 'Linear Foot' },
      { value: 'acre', label: 'Per acre' },
      { value: 'hour', label: 'Per hour' },
      { value: 'each', label: 'Each' },
      { value: 'job', label: 'Per job' },
    ],
  },
  starterReports: SERVICE_REPORTS,
  reportsOverview: SERVICE_REPORTS_OVERVIEW,
  // No door knocking and no call center: a lawn office's leads come in by phone, web, ads and referrals.
  hiddenLeadSources: ['door_to_door', 'call_center'],
  dashboard: { cards: SERVICE_DASHBOARD_CARDS },
}

const exteriorCleaning: IndustryProfile = {
  id: 'exterior_cleaning',
  siteVisitType: { name: 'Estimate Visit', description: 'On-site visit to look at the property and give a quote', durationMinutes: 30 },
  proposalContent: EXTERIOR_CLEANING_PROPOSAL_CONTENT,
  version: 11,
  label: 'Exterior cleaning',
  description: 'Pressure washing, soft washing, window and gutter cleaning — one-off and repeat.',
  // Door knocking stays on: many cleaning companies sell door to door.
  features: { incentives: false, tradePapers: false, servicePlans: true, quoteApproval: true, materialOrdering: false, aiTasks: false, ...ROOF_ONLY_OFF },
  trades: [
    { label: 'Pressure washing', matchKeywords: ['pressure ?wash', 'power ?wash'] },
    { label: 'Soft wash', matchKeywords: ['soft ?wash', 'house wash', 'roof wash'] },
    { label: 'Window cleaning', matchKeywords: ['\\bwindows?\\b'] },
    { label: 'Gutter cleaning', matchKeywords: ['gutter'] },
  ],
  terms: { inspection: 'Estimate', proposal: 'Quote', install: 'Service', installed: 'Done', leadName: 'Customer / company name', addOn: 'Item', addOns: 'Items', proposalSettings: 'Quotes & price book', subs: 'Crews & subcontractors', sub: 'Crew or sub', subLabel: 'Crew', customerLabel: 'Customer' },
  nav: { order: SERVICE_NAV_ORDER, hidden: SERVICE_NAV_HIDDEN, phoneTabs: SERVICE_PHONE_TABS },
  settingsHidden: [LEGACY_CREWS_SCREEN],
  // Words for the price book card: these companies say "items", never "add-ons" (roofing keeps its registry wording).
  settingsText: { '/admin/pricing?tab=price-book': 'Price book items, price visibility, quote templates and service prices' },
  outcomeText: {
    no_problems_found: { label: 'Nothing needed', description: 'The property looked fine; no work needed' },
    needs_repair: { label: 'Small job', description: 'A small fix, not a full job' },
  },
  dispositionText: { bad_roof: 'Not a fit (no contact)' },
  today: {
    order: ['todays-visits', 'skipped-visits', 'unsigned-proposals', 'jobs-to-schedule', 'awaiting-payment', 'door-collections', 'unpaid-invoices'],
    hidden: [],
    texts: {
      'Proposals waiting for a signature': 'Quotes awaiting approval',
      'Proposals waiting over a week, still unsigned': 'Quotes waiting over a week',
      'Sold jobs with no install date': 'Approved jobs with no date',
      'Installs past their date and not started': 'Jobs past their date, not started',
      'Nothing waiting on a customer.': 'No quotes waiting on a customer.',
      'Every sold job has an install date.': 'Every approved job has a date.',
    },
    planned: [],
    ownerTiles: SERVICE_OWNER_TILES,
    allClear: 'No exceptions: every visit has an outcome, every plan has a next visit, nothing is stuck.',
  },
  pricebook: {
    serviceTypeUnits: [],
    adderCategories: ['Pressure washing', 'Soft wash', 'Window cleaning', 'Gutter cleaning', 'Other'],
    units: [
      { value: 'per_sqft', label: 'Per sq ft' },
      { value: 'lf', label: 'Linear Foot' },
      { value: 'each', label: 'Each' },
      { value: 'home', label: 'Per home' },
      { value: 'service', label: 'Per service' },
      { value: 'visit', label: 'Per visit' },
      { value: 'hour', label: 'Per hour' },
      { value: 'job', label: 'Per job' },
    ],
  },
  starterReports: SERVICE_REPORTS,
  reportsOverview: SERVICE_REPORTS_OVERVIEW,
  // Door knocking stays on for cleaning companies; there is no call center.
  hiddenLeadSources: ['call_center'],
  dashboard: { cards: SERVICE_DASHBOARD_CARDS },
}

/** Stage templates for a home builder: a new build and a major remodel. Durations are workdays; trade labels match the profile's trades. */
const HOME_BUILDER_SCHEDULE_TEMPLATES: readonly ScheduleTemplate[] = [
  {
    id: 'new_home',
    label: 'New home build',
    stages: [
      { key: 'permits', name: 'Permits', workdays: 10, dependsOn: [] },
      { key: 'site_work', name: 'Site work', tradeLabel: 'Site work', workdays: 5, dependsOn: ['permits'] },
      { key: 'foundation', name: 'Foundation', tradeLabel: 'Foundation', workdays: 7, dependsOn: ['site_work'] },
      { key: 'framing', name: 'Framing', tradeLabel: 'Framing', workdays: 15, dependsOn: ['foundation'] },
      { key: 'roofing', name: 'Roofing', tradeLabel: 'Roofing', workdays: 4, dependsOn: ['framing'] },
      { key: 'plumbing', name: 'Plumbing rough-in', tradeLabel: 'Plumbing', workdays: 5, dependsOn: ['framing'] },
      { key: 'electrical', name: 'Electrical rough-in', tradeLabel: 'Electrical', workdays: 5, dependsOn: ['framing'] },
      { key: 'hvac', name: 'HVAC rough-in', tradeLabel: 'HVAC', workdays: 4, dependsOn: ['framing'] },
      { key: 'rough_inspection', name: 'Rough-in inspection', workdays: 2, dependsOn: ['roofing', 'plumbing', 'electrical', 'hvac'] },
      { key: 'drywall', name: 'Insulation and drywall', tradeLabel: 'Finishes', workdays: 10, dependsOn: ['rough_inspection'] },
      { key: 'finishes', name: 'Trim, paint and flooring', tradeLabel: 'Finishes', workdays: 20, dependsOn: ['drywall'] },
      { key: 'final_inspection', name: 'Final inspection', workdays: 2, dependsOn: ['finishes'] },
      { key: 'walkthrough', name: 'Customer walkthrough', workdays: 1, dependsOn: ['final_inspection'] },
    ],
  },
  {
    id: 'remodel',
    label: 'Major remodel',
    stages: [
      { key: 'permits', name: 'Permits', workdays: 7, dependsOn: [] },
      { key: 'demo', name: 'Demo', workdays: 3, dependsOn: ['permits'] },
      { key: 'framing', name: 'Framing', tradeLabel: 'Framing', workdays: 5, dependsOn: ['demo'] },
      { key: 'plumbing', name: 'Plumbing', tradeLabel: 'Plumbing', workdays: 3, dependsOn: ['framing'] },
      { key: 'electrical', name: 'Electrical', tradeLabel: 'Electrical', workdays: 3, dependsOn: ['framing'] },
      { key: 'drywall', name: 'Drywall', tradeLabel: 'Finishes', workdays: 6, dependsOn: ['plumbing', 'electrical'] },
      { key: 'finishes', name: 'Paint, trim and flooring', tradeLabel: 'Finishes', workdays: 10, dependsOn: ['drywall'] },
      { key: 'punch', name: 'Punch list', workdays: 3, dependsOn: ['finishes'] },
    ],
  },
]

const homeBuilder: IndustryProfile = {
  id: 'home_builder',
  proposalContent: HOME_BUILDER_PROPOSAL_CONTENT,
  version: 14,
  label: 'Home builder',
  description: 'New homes and major remodels run as projects with many trades and subcontractors.',
  features: { canvassing: false, incentives: false, projectTools: true, fundingPlan: true, tradeBills: true, customerPortal: true, masterInvoices: true, quoteApproval: true, aiTasks: false, ...ROOF_ONLY_OFF },
  trades: [
    { label: 'Site work', matchKeywords: ['site work', 'grading', 'excavat', 'clearing'] },
    { label: 'Foundation', matchKeywords: ['foundation', 'footing', 'slab'] },
    { label: 'Framing', matchKeywords: ['framing', 'truss'] },
    { label: 'Roofing', matchKeywords: ['roof', 'shingle'] },
    { label: 'Plumbing', matchKeywords: ['plumb'] },
    { label: 'Electrical', matchKeywords: ['electric'] },
    { label: 'HVAC', matchKeywords: ['hvac', 'duct'] },
    { label: 'Finishes', matchKeywords: ['drywall', 'paint', 'trim', 'floor', 'cabinet'] },
  ],
  terms: { job: 'Project', jobs: 'Projects', jobBoard: 'Project board', productionBoard: 'Project board', inspection: 'Site visit', proposal: 'Bid', install: 'Build', installed: 'Built', subs: 'Trade partners', sub: 'Trade partner', leadName: 'Client / company name', addOn: 'Item', addOns: 'Items', proposalSettings: 'Quotes & price book', subLabel: 'Trade partner', customerLabel: 'Client' },
  nav: { order: ['today', 'dashboard', 'jobs', 'customers', 'pipeline', 'quotes', 'money', 'reports', 'sisu'], hidden: ['/inside-sales', '/ops/checkups', '/projects', '/opportunities'], phoneTabs: SERVICE_PHONE_TABS },
  dashboard: { cards: PROJECT_DASHBOARD_CARDS },
  settingsHidden: [LEGACY_CREWS_SCREEN],
  // Words for the price book card: these companies say "items", never "add-ons" (roofing keeps its registry wording).
  settingsText: { '/admin/pricing?tab=price-book': 'Price book items, price visibility, quote templates and service prices' },
  today: {
    order: ['jobs-to-schedule', 'overdue-installs', 'unsigned-proposals', 'awaiting-payment', 'unpaid-invoices'],
    hidden: [],
    texts: {
      'Nothing waiting on a customer.': 'No bids waiting on a customer.',
      'Every sold job has an install date.': 'Every signed project has a start date.',
      'Materials are ordered on every open job.': 'Materials are ordered on every open project.',
      'Proposals waiting for a signature': 'Bids waiting for a signature',
      'Proposals waiting over a week, still unsigned': 'Bids waiting over a week, still unsigned',
      'Jobs to schedule': 'Projects to schedule',
      'Sold jobs with no install date': 'Signed projects with no start date',
      'Installs past their date and not started': 'Projects past their start date',
    },
    planned: [],
    allClear: 'No exceptions: every signed project has a start date, every bid has an answer, nothing is stuck.',
  },
  pricebook: {
    serviceTypeUnits: [],
    adderCategories: ['Site work', 'Foundation', 'Framing', 'Roofing', 'Plumbing', 'Electrical', 'HVAC', 'Finishes', 'Allowances', 'Other'],
    units: [
      { value: 'each', label: 'Each' },
      { value: 'per_sqft', label: 'Per sq ft' },
      { value: 'lf', label: 'Linear Foot' },
      { value: 'yard', label: 'Per cubic yard' },
      { value: 'acre', label: 'Per acre' },
      { value: 'hour', label: 'Per hour' },
      { value: 'job', label: 'Per job' },
    ],
  },
  starterReports: SERVICE_REPORTS,
  scheduleTemplates: HOME_BUILDER_SCHEDULE_TEMPLATES,
}

/** Lawn's hidden entries, except Financing programs: trades sell installs and replacements on lender financing. */
const SERVICE_TRADES_SETTINGS_HIDDEN = LAWN_SETTINGS_HIDDEN.filter((h) => h !== '/admin/financing-programs')

/**
 * Plumbing, HVAC and electrical. Starts from the lawn profile's switches, without yard measuring and with reminders,
 * equipment, inventory and online payments on. Texting is not set: the company turns it on once a number is registered.
 */
const serviceTrades: IndustryProfile = {
  id: 'service_trades',
  siteVisitType: { name: 'Estimate Visit', description: 'On-site visit to look at the problem and give a quote', durationMinutes: 60 },
  proposalContent: SERVICE_TRADES_PROPOSAL_CONTENT,
  version: 1,
  label: 'Service trades',
  description: 'Plumbing, HVAC and electrical: service calls, repairs, installs and maintenance plans.',
  features: { canvassing: false, incentives: false, tradePapers: false, servicePlans: true, timeTracking: true, hourlyBilling: true, customerMessages: true, customerPortal: true, quoteApproval: true, reminders: true, equipment: true, inventory: true, onlinePayments: true, areaMeasure: false, materialOrdering: false, aiTasks: false, ...ROOF_ONLY_OFF },
  trades: [
    { label: 'Plumbing', matchKeywords: ['plumb', 'water heater', 'faucet', 'toilet', 'leak'] },
    { label: 'HVAC', matchKeywords: ['hvac', 'furnace', 'air condition', '\\ba/?c\\b', 'heat pump', 'duct'] },
    { label: 'Electrical', matchKeywords: ['electric', 'wiring', 'breaker', 'outlet'] },
    { label: 'Drain & sewer', matchKeywords: ['\\bdrain', 'sewer', 'septic', 'clog'] },
    { label: 'Install & replacement', matchKeywords: ['install', 'replace'] },
  ],
  terms: {
    subs: 'Techs & subcontractors',
    sub: 'Tech or sub',
    leadName: 'Customer / company name',
    visit: 'Service call',
    visits: 'Service calls',
    inspection: 'Estimate',
    proposal: 'Quote',
    install: 'Work',
    installed: 'Done',
    addOn: 'Item',
    addOns: 'Items',
    proposalSettings: 'Quotes & price book',
    subLabel: 'Tech',
    customerLabel: 'Customer',
  },
  // Schedule (dispatch) is a page of the Jobs section, so Jobs sits right after Today.
  nav: { order: ['today', 'jobs', 'customers', 'quotes', 'dashboard', 'pipeline', 'money', 'reports', 'sisu'], hidden: SERVICE_NAV_HIDDEN, phoneTabs: ['today', 'jobs', 'customers', 'quotes'] },
  settingsHidden: SERVICE_TRADES_SETTINGS_HIDDEN,
  jobPhotos: 'optional',
  outcomeText: {
    no_problems_found: { label: 'Nothing needed', description: 'Everything checked out; no work needed' },
    needs_repair: { label: 'Small job', description: 'A small fix, not a full job' },
  },
  dispositionText: { bad_roof: 'Not a fit (no contact)' },
  settingsText: {
    '/admin/pricing?tab=price-book': 'Price book items, price visibility, quote templates and service prices',
    '/admin/scheduling': 'Who takes estimates and your calendar settings',
    '/admin/teams': 'Groups of people in your company',
    '/admin/regions': 'The areas your company works in',
    '/admin/email-blasts': 'Who gets sale and payment emails, and the owner morning update',
    '/admin/subs': 'Your own techs and outside subs: members, phone links and calendar sharing',
    '/admin/time': 'Tech time for the pay week; who clocks in is set on each crew under Techs & subcontractors',
  },
  today: {
    order: ['todays-visits', 'skipped-visits', 'leads-waiting', 'unsigned-proposals', 'jobs-to-schedule', 'unscheduled-jobs', 'overdue-installs', 'door-collections', 'unpaid-invoices', 'awaiting-payment', 'today-appointments', 'outcomes-to-log', 'no-outcome'],
    hidden: [],
    texts: {
      'Proposals waiting for a signature': 'Quotes awaiting approval',
      'Proposals waiting over a week, still unsigned': 'Quotes waiting over a week',
      'Sold jobs with no install date': 'Approved jobs with no date',
      'Installs past their date and not started': 'Jobs past their date, not started',
      'Finished, waiting on payment': 'Finished, not paid yet',
      "Today's appointments": "Today's estimates",
      'Appointments with no outcome logged': 'Estimates with no outcome logged',
      'Nothing waiting on a customer.': 'No quotes waiting on a customer.',
      'No more appointments today.': 'No more estimates today.',
      'Every past appointment has an outcome.': 'Every past estimate has an outcome.',
      'Every sold job has an install date.': 'Every approved job has a date.',
    },
    planned: [],
    ownerTiles: SERVICE_OWNER_TILES,
    allClear: 'No exceptions: every service call has an outcome, every plan has a next one, nothing is stuck.',
  },
  pricebook: {
    serviceTypeUnits: [],
    adderCategories: ['Plumbing', 'HVAC', 'Electrical', 'Drain & sewer', 'Install & replacement', 'Materials', 'Other'],
    units: [
      { value: 'each', label: 'Each' },
      { value: 'job', label: 'Per job' },
      { value: 'hour', label: 'Per hour' },
    ],
  },
  starterReports: SERVICE_REPORTS,
  reportsOverview: SERVICE_REPORTS_OVERVIEW,
  hiddenLeadSources: ['door_to_door', 'call_center'],
  dashboard: { cards: SERVICE_DASHBOARD_CARDS },
}

export const INDUSTRY_PROFILES: Readonly<Record<IndustryProfileId, IndustryProfile>> = Object.freeze({
  roofing,
  lawn_landscape: lawnLandscape,
  exterior_cleaning: exteriorCleaning,
  home_builder: homeBuilder,
  service_trades: serviceTrades,
})

/** The profile id stored on a company (`settings.profile.id`), else roofing (today's app). Unknown ids → roofing. */
export function storedProfileId(settings: unknown): IndustryProfileId {
  const s = settings && typeof settings === 'object' && !Array.isArray(settings) ? (settings as Record<string, unknown>) : {}
  const p = s.profile && typeof s.profile === 'object' && !Array.isArray(s.profile) ? (s.profile as Record<string, unknown>) : {}
  return isIndustryProfileId(p.id) ? p.id : DEFAULT_INDUSTRY_PROFILE
}
