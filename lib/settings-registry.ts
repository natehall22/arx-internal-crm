/**
 * The one list of everything an admin can configure, grouped, for the Settings page (app/admin/page.tsx). Cards with no page of their own live at /admin/s/<slug> (app/admin/s/[section]/page.tsx), gated by this same list.
 * Access mirrors what each card's own gate has always been (the hub only hides what the page itself would refuse).
 */
import type { OrgFeature, OrgFeatures } from '@/lib/org-features'
import type { IndustryProfileId, Terms } from '@/lib/industry-profiles'

/** `superAdmin` = `isSuperAdmin` (users.is_super_admin) — stricter than `owner`, which also lets the owner role in. */
export type SettingsAccess = 'leadership' | 'cost' | 'payroll' | 'superuser' | 'workAreas' | 'owner' | 'superAdmin' | 'planTemplates' | 'formTemplates' | 'jobProfit'

/** `cards` = a topic page (/admin/s/<page>): the hub shows the page, not each card; it is shown when at least one of its SETTINGS_CARDS is, and its text and search words come from the cards this viewer can see.
 * `feature` = hidden when the company has that feature switched off (lib/org-features.ts). */
export type SettingsItem = { title: string; description: string; href: string; access: SettingsAccess; keywords?: string; feature?: OrgFeature; /** Hidden only when ALL of these are off. */ anyFeature?: readonly OrgFeature[]; profile?: IndustryProfileId; cards?: string[]; cardLinks?: SettingsCardLink[] }
/** A viewer-visible card on a topic page, for search deep links. */
export type SettingsCardLink = { title: string; href: string; hay: string }
export type SettingsGroup = { id: string; title: string; items: SettingsItem[] }

/** Settings that are cards open on a topic page: /admin/s/<page>#<card>. */
export const SETTINGS_SECTION_PREFIX = '/admin/s/'

export const SETTINGS_GROUPS: SettingsGroup[] = [
  {
    id: 'people',
    title: 'People & access',
    items: [
      { title: 'Users', description: 'Accounts, roles and who reports to whom', href: '/admin/users', access: 'leadership' },
      { title: 'Roles & permissions', description: 'Roles, presets and what each person can do', href: '/admin/roles', access: 'leadership', keywords: 'presets permission templates individual' },
      { title: 'Money access', description: 'Who can see company financials and who can record job money (owners only)', href: '/admin/money-access', access: 'owner', keywords: 'financials permission payments profit' },
      { title: 'Teams', description: 'Sales teams within regions', href: '/admin/teams', access: 'leadership' },
      { title: 'Regions', description: 'Geographic regions for the company', href: '/admin/regions', access: 'leadership' },
    ],
  },
  {
    id: 'money',
    title: 'Money',
    items: [
      { title: 'Payments & tax', description: 'Sales tax, payment terms, online payments, QuickBooks and hourly billing (owners only)', href: '/admin/s/payments', access: 'superAdmin', cards: ['/admin/s/payments#sales-tax', '/admin/s/payments#payment-terms', '/admin/s/payments#online-payments', '/admin/s/payments#quickbooks', '/admin/s/payments#hourly-billing', '/admin/s/payments#auto-draft-invoice'], keywords: 'stripe tax accounting' },
      { title: 'Compensation plans', description: 'Commission structures and who is on which plan', href: '/admin/comp-plans', access: 'leadership', feature: 'payroll', keywords: 'commission pay plan default' },
      { title: 'Payroll & commissions', description: 'Pay periods, hourly entry, statements and exports', href: '/admin/payroll', access: 'payroll', feature: 'payroll' },
      { title: 'Job profit tracker', description: 'Contract, costs, profit and owner draw by job', href: '/admin/job-profit-tracker', access: 'jobProfit', feature: 'jobCosts' },
      { title: 'Goals & forecast', description: 'Monthly targets, scorecard and revenue forecast', href: '/admin/goals', access: 'superuser', feature: 'fullReports' },
    ],
  },
  {
    id: 'sales',
    title: 'Sales setup',
    items: [
      { title: 'Quotes & signing', description: 'Proposal wording, quote links and deposits, and the e-sign notice and reminders (owners only)', href: '/admin/s/quotes', access: 'superAdmin', cards: ['/admin/s/quotes#proposal-content', '/admin/s/quotes#quotes', '/admin/s/quotes#price-lock', '/admin/s/quotes#margin-travel', '/admin/s/quotes#signing', '/admin/s/quotes#agreement-name', '/admin/s/quotes#report-links'], keywords: 'proposal quote deposit esign signature' },
      { title: 'Pricing', description: 'Price book items and add-ons, price lists, price visibility, proposal PDF templates, and service types and prices', href: '/admin/pricing?tab=price-book', access: 'leadership', keywords: 'adders price book pricing costs price per square service types pricebook ventilation gutters skylights' },
      { title: 'Financing programs', description: 'Lenders, APR, term and the dealer fee', href: '/admin/financing-programs', access: 'leadership' },
      { title: 'Appointment scheduling', description: 'Round-robin and appointment settings', href: '/admin/scheduling', access: 'leadership', keywords: 'calendar google' },
      { title: 'Forms', description: 'Forms and agreements to sign: upload once, place the fields, reuse as saved forms.', href: '/signing#templates', access: 'formTemplates', keywords: 'signature sign esign agreement document template contract' },
      { title: 'Connect your website', description: 'Your own request page for customers, links and a QR code to share, and whether each way leads come in is working', href: '/admin/campaigns?tab=website', access: 'superuser', keywords: 'website form request page quote contact google facebook link button qr leads broken test' },
      { title: 'Campaigns & lead sources', description: 'Marketing campaigns and inbound lead webhooks', href: '/admin/campaigns', access: 'leadership' },
      { title: 'Lead routing', description: 'Who gets new website leads (one person, take turns, or by service) and reminders for leads nobody has contacted', href: '/admin/lead-routing', access: 'superuser', keywords: 'assign round robin turns website form inquiry owner overdue follow up untouched' },
      { title: 'Work areas', description: 'Draw canvass areas and assign reps or teams', href: '/canvass?areas=1', access: 'workAreas', keywords: 'territories', feature: 'canvassing' },
      { title: 'Print Kit', description: 'Door-drop kit, appointment cards and print tools', href: '/admin/print-kit', access: 'leadership' },
      { title: 'Sisu program', description: 'Heats, badges, setter ramp and accountability', href: '/admin/sisu/incentives', access: 'leadership', anyFeature: ['incentives', 'payroll'], keywords: 'sisu incentives ramp heats badges' },
      { title: 'Door drops', description: 'Door-drop campaigns', href: '/admin/door-drop', access: 'leadership', profile: 'roofing' },
      { title: 'Inspection feedback', description: 'Pending feedback and reminders to closers', href: '/admin/inspection-feedback', access: 'leadership' },
      { title: 'Roof measure tool', description: 'In-house satellite roof measurement', href: '/tools/roof-measure', access: 'leadership', feature: 'roofMeasure' },
      { title: 'Email blasts', description: 'Who gets sale, payment and funding emails', href: '/admin/email-blasts', access: 'leadership' },
      { title: 'Customer portal', description: 'Who can sign in to their account and how install dates read (owners only)', href: '/admin/customer-portal', access: 'superAdmin', feature: 'customerPortal', keywords: 'portal customer account invite sign in install date week photos' },
      { title: 'Customer messages', description: 'Visit reminders, “on the way” and “done” emails, quote follow-ups and invoice reminders (owners only)', href: '/admin/customer-messages', access: 'superAdmin', feature: 'customerMessages', keywords: 'reminder email notify customer automatic follow up unsubscribe quiet hours overdue on the way' },
      { title: 'Texting', description: 'Your company’s texting number and its status, the details carriers ask for, usage and texts nobody could be matched to (owners only)', href: '/admin/texting', access: 'superAdmin', feature: 'texting', keywords: 'sms text message number 10dlc stop opt out consent reminders' },
    ],
  },
  {
    id: 'operations',
    title: 'Operations',
    items: [
      { title: 'Jobs & plans', description: 'Service plans, membership packages, job catch-up, customer checkups and crew incentives', href: '/admin/s/jobs', access: 'leadership', cards: ['/admin/s/jobs#plan-templates', '/admin/s/jobs#packages', '/admin/s/jobs#after-photos', '/admin/s/jobs#job-checklists', '/admin/s/jobs#soft-wash', '/admin/s/jobs#nightly-schedule', '/admin/s/jobs#job-catch-up', '/admin/s/jobs#checkups', '/admin/s/jobs#crew-incentives', '/admin/s/jobs#insurance-claims', '/admin/s/jobs#fleet'], keywords: 'recurring stuck bonus' },
      { title: 'Job setup', description: 'Your trades list and work categories: Residential, Commercial, New build and your own (owners only)', href: '/admin/job-setup', access: 'superAdmin', keywords: 'trades crews gutters siding windows categories category residential commercial new build' },
      { title: 'Subcontractors', description: 'Sub network, contacts and calendar sharing', href: '/admin/subs', access: 'leadership', keywords: 'subs crews installers' },
      { title: 'Crews', description: 'In-house installation crews', href: '/admin/crews', access: 'leadership' },
      { title: 'Time clock', description: 'Crew time for the pay week; who clocks in is set on each crew under Subcontractors', href: '/admin/time', access: 'payroll', keywords: 'hours clock in out timesheet lunch overtime', feature: 'timeTracking' },
      { title: 'Vendors', description: 'Suppliers and subs you order from: order emails, default supplier per trade, accounts', href: '/admin/suppliers', access: 'leadership', feature: 'jobCosts', keywords: 'suppliers abc materials purchase orders' },
    ],
  },
  {
    id: 'system',
    title: 'System',
    items: [
      { title: 'Company & features', description: 'Your type of business (set by the product team), and which parts of the app are on (owners only)', href: '/admin/s/company', access: 'superAdmin', cards: ['/admin/s/company#industry-profile', '/admin/s/company#features', '/admin/s/company#look', '/admin/s/company#customer-color', '/admin/s/company#colors', '/admin/s/company#daily-welcome', '/admin/s/company#google-review'], keywords: 'industry profile switch' },
      { title: 'Company settings', description: 'Workflows, dispositions and system options', href: '/admin/settings', access: 'leadership' },
      { title: 'Move from Jobber', description: 'Bring customers, properties, plans, invoices and your price book over from Jobber (owners only)', href: '/admin/import/jobber', access: 'superAdmin', keywords: 'import migrate csv export switch move jobber clients data' },
      { title: 'Move signed documents', description: 'Bring contracts already signed in DocuSign, Dropbox Sign or PandaDoc into customer documents (owners only)', href: '/admin/import/signed-documents', access: 'superAdmin', keywords: 'import docusign dropbox sign pandadoc signed contracts envelopes zip pdf move' },
      { title: 'Custom fields', description: 'Your own fields on customers, properties and jobs (owners only)', href: '/admin/custom-fields', access: 'superAdmin', keywords: 'contact fields project fields work order fields extra gate code dropdown required' },
      { title: 'AI connector', description: 'Let people use Claude or ChatGPT to look things up as themselves: who is connected, activity (owners only)', href: '/admin/ai-connector', access: 'superAdmin', keywords: 'ai claude chatgpt mcp assistant connector openai' },
      { title: 'Support access', description: 'Let the product support team into your company for a time you choose, end it any time, and see everything they did (owners only)', href: '/admin/support-access', access: 'superAdmin', keywords: 'support help access login as grant staff audit log' },
      { title: 'Two-step sign-in', description: 'Who has set up an authenticator app, the days people get to set one up, and resetting a lost phone (owners only)', href: '/admin/two-step', access: 'superAdmin', keywords: 'mfa 2fa two factor authenticator security login code phone reset backup' },
      { title: 'Dashboard settings', description: 'What shows on each dashboard', href: '/admin/dashboard-settings', access: 'leadership' },
      { title: 'Announcements', description: "What's-new banners shown to the team", href: '/admin/announcements', access: 'leadership' },
      { title: 'My settings', description: 'Your profile, notifications and Google Calendar', href: '/settings', access: 'leadership' },
    ],
  },
]

/**
 * Settings that are cards on a topic page (/admin/s/<page>#<card>). Not menu entries of their own: each belongs to exactly one page
 * entry's `cards`. Their access/feature/profile is the gate for the card AND for whether the page lists it.
 */
export const SETTINGS_CARDS: SettingsItem[] = [
      { title: 'Nightly schedule', description: 'Roll unfinished visits and job crew work to the next working day, and the end-of-day reminder (owners only)', href: '/admin/s/jobs#nightly-schedule', access: 'superAdmin', feature: 'projectTools', keywords: 'roll unfinished carry over end of day reminder crew not ready' },
      { title: 'Service plans', description: 'Recurring services like weekly or bi-weekly mowing: seasons, prices, what’s included', href: '/admin/s/jobs#plan-templates', access: 'planTemplates', feature: 'servicePlans', keywords: 'mowing recurring plan template weekly biweekly season' },
      { title: 'Soft wash at the door', description: 'Reps sell a one-visit soft wash from the canvass map: plan type, the soft wash sub, wash days, washes a day, price and the agreement (owners only)', href: '/admin/s/jobs#soft-wash', access: 'superAdmin', feature: 'softWash', keywords: 'soft wash siding house wash door canvass pressure wash' },
      { title: 'Membership packages', description: 'Annual packages: a flat monthly price for a list of included services and the months they happen', href: '/admin/s/jobs#packages', access: 'planTemplates', feature: 'servicePlans', keywords: 'package membership annual bronze silver gold included services monthly' },
      { title: 'Job checklists', description: 'A checklist per type of work: the crew checks it off on their phone, photo items and the builder super’s sign-off, and the job can’t be marked done until it’s finished (owners and admins)', href: '/admin/s/jobs#job-checklists', access: 'planTemplates', feature: 'servicePlans', keywords: 'checklist sign-off signoff super builder signature crew done template' },
      { title: 'Required after photos', description: 'Crews must take the front, back, left and right photos before a lot stop or a service visit can be marked done (owners and admins)', href: '/admin/s/jobs#after-photos', access: 'planTemplates', feature: 'servicePlans', keywords: 'after photos required front back left right proof builder lot visit done' },
      { title: 'Inspection report links', description: 'How long the link in an inspection report email keeps opening (owners only)', href: '/admin/s/quotes#report-links', access: 'superAdmin', keywords: 'inspection report share link expire expiry turn off forward' },
      { title: 'E-sign settings', description: 'The e-sign notice, decline, filing, reminders and signed-copy emails (owners only)', href: '/admin/s/quotes#signing', access: 'superAdmin', keywords: 'signature signing esign reminder decline signed copy notice' },
      { title: 'Agreement name', description: 'What you call the agreement customers sign, e.g. Contractor Agreement (owners only)', href: '/admin/s/quotes#agreement-name', access: 'superAdmin', keywords: 'agreement contract name installation contractor rename title signing pdf' },
      { title: 'Payment terms', description: 'When invoices are due: due on receipt, Net 15 or Net 30 (a customer can have their own; owners only)', href: '/admin/s/payments#payment-terms', access: 'superAdmin', keywords: 'net 30 net 15 due date overdue invoice terms' },
      { title: 'Online payments', description: 'Connect your Stripe account, pay links, bank payments and automatic payments (owners only)', href: '/admin/s/payments#online-payments', access: 'superAdmin', feature: 'onlinePayments', keywords: 'stripe card credit ach bank autopay pay link deposit' },
      { title: 'QuickBooks', description: 'Connect your QuickBooks Online company (owners only)', href: '/admin/s/payments#quickbooks', access: 'superAdmin', feature: 'quickbooks', keywords: 'quickbooks accounting bookkeeper books intuit qbo' },
      { title: 'Sales tax', description: 'Tax rates on quotes and invoices, the default, or no tax at all (owners only)', href: '/admin/s/payments#sales-tax', access: 'superAdmin', keywords: 'tax rate state county exempt taxable vat' },
      { title: 'Proposal content', description: 'The cover subtitle, process steps and why-choose-us text on the proposal PDF (owners only)', href: '/admin/s/quotes#proposal-content', access: 'superAdmin', keywords: 'proposal quote pdf cover process why choose us wording text line prices hide show pricing' },
      { title: 'Quotes', description: 'Default deposit, how long quote links work, and the terms customers approve (owners only)', href: '/admin/s/quotes#quotes', access: 'superAdmin', feature: 'quoteApproval', keywords: 'quote proposal approval deposit terms online' },
      { title: 'Price lock', description: 'Reps quote at the price book price or inside a discount band; beyond it an owner approves before the quote goes out (owners only)', href: '/admin/s/quotes#price-lock', access: 'superAdmin', keywords: 'price lock discount band approval list price reason typed lines quote' },
      { title: 'Margin and travel', description: 'Live margin bar for people who see costs, quick pricing screen, sod waste and the travel fee by driving miles (owners only)', href: '/admin/s/quotes#margin-travel', access: 'superAdmin', keywords: 'margin profit break even overhead goal travel fee mileage miles sod waste quick pricing calculator' },
      { title: 'Insurance claims', description: 'The next step and days for each claim stage, depreciation package reminders, and what homeowners see (owners only)', href: '/admin/s/jobs#insurance-claims', access: 'superAdmin', feature: 'insurance', keywords: 'insurance claim carrier adjuster depreciation acv supplement next step reminder' },
      { title: 'Fleet & equipment', description: 'Who gets a Task when a crew reports a problem or service, registration or insurance comes due (owners only)', href: '/admin/s/jobs#fleet', access: 'superAdmin', feature: 'equipment', keywords: 'fleet truck trailer vehicle mower equipment service registration insurance problem' },
      { title: 'Crew incentives', description: 'Automatic crew bonuses for visits done right, beating the time, reviews and weekly targets; each one still needs an owner’s approval (owners only)', href: '/admin/s/jobs#crew-incentives', access: 'superAdmin', feature: 'payroll', profile: 'lawn_landscape', keywords: 'bonus crew incentive callback review target split photos' },
      { title: 'Hourly billing', description: 'Rounding, minimum hours per visit, drive time and crew-hours for work billed by the hour (owners only)', href: '/admin/s/payments#hourly-billing', access: 'superAdmin', keywords: 'time materials t&m hourly rounding minimum trip charge tractor equipment', feature: 'hourlyBilling' },
      { title: 'Draft invoice when a visit is done', description: 'Make a draft invoice for a per-visit plan visit the moment it is marked done; nothing is sent (owners only)', href: '/admin/s/payments#auto-draft-invoice', access: 'superAdmin', feature: 'servicePlans', keywords: 'auto invoice automatic invoicing complete done visit draft' },
      { title: 'Job catch-up', description: 'One line per job: who has it, what’s next, what’s stuck', href: '/admin/s/jobs#job-catch-up', access: 'leadership', keywords: 'asana stuck board status where this stands owner working days' },
      { title: 'Customer checkups', description: 'Inspections and check-in calls after every install', href: '/admin/s/jobs#checkups', access: 'leadership', keywords: 'maintenance mid year annual inspection follow up past customers' },
      { title: 'Industry profile', description: 'Your type of business (set by the product team; owners can see it, not change it)', href: '/admin/s/company#industry-profile', access: 'superAdmin', keywords: 'roofing lawn landscape cleaning builder template industry terminology' },
      { title: 'Features', description: 'Turn whole parts of the app on or off for your company (owners only)', href: '/admin/s/company#features', access: 'superAdmin', keywords: 'canvass insurance roof measure sisu incentives squares switch hide' },
      { title: 'Look', description: 'Your company’s own colors on the dashboard and quote builder: Plain, a ready-made look, or your colors (owners only)', href: '/admin/s/company#look', access: 'superAdmin', keywords: 'look color colour colors theme brand cream gold navy style appearance' },
      { title: 'Customer button color', description: 'The button color on the quotes, signing, account and pay pages your customers see (owners and admins)', href: '/admin/s/company#customer-color', access: 'planTemplates', keywords: 'customer button color colour quote signing portal pay page brand' },
      // planTemplates = admins and owners.
      { title: 'Colors', description: 'The color each trade and type of work wears on the schedule, lists and charts', href: '/admin/s/company#colors', access: 'planTemplates', keywords: 'color colour colors coding trade category palette legend' },
      { title: 'Daily welcome', description: 'A good-morning card with the date and a quote, once a day for each person (owners only)', href: '/admin/s/company#daily-welcome', access: 'superAdmin', keywords: 'welcome greeting good morning quote verse pop-up popup' },
      { title: 'Google review link', description: 'Where your review requests send customers (owners only)', href: '/admin/s/company#google-review', access: 'superAdmin', keywords: 'google reviews review request link' },
]

/** Old `/admin#<card>` anchors -> the card's new place (`/admin/s/<page>#<card>`), for bookmarks and emails sent before the split. */
export const LEGACY_ANCHOR_HREFS: Record<string, string> = Object.fromEntries(SETTINGS_CARDS.map((c) => [c.href.split('#')[1], c.href]))

export type SettingsViewer = { role: string }

const LEADERSHIP = ['admin', 'owner', 'regional_manager', 'regional_setter_manager', 'sales_manager', 'setter_manager', 'manager', 'operations']

export function canOpenSettingsHub(role: string): boolean {
  return LEADERSHIP.includes(role)
}

export type SettingsFlags = { canCost: boolean; canPayroll: boolean; canSuperuser: boolean; canWorkAreas: boolean; canOwner?: boolean; canSuperAdmin?: boolean; /** Plan templates and packages: admins and owners (lib/service-plans-access.ts canManageTemplates, the same predicate the routes use). */ canPlanTemplates?: boolean; /** Saved forms (signing templates): `mayManageSavedForms` in lib/signing/access.ts (`teams:manage` + `contracts:send`, not barred), resolved by settingsFlagsFor. */ canFormTemplates?: boolean; /** lib/job-profit-access.ts, the tracker page's own rule. */ canJobProfit?: boolean; features?: Partial<OrgFeatures>; terms?: Pick<Terms, 'subs'>; profileId?: IndustryProfileId; hiddenHrefs?: readonly string[]; text?: Readonly<Record<string, string>> }

const findItem = (href: string) => [...SETTINGS_GROUPS.flatMap((g) => g.items), ...SETTINGS_CARDS].find((i) => i.href === href)

/** The ONE gate for a hub entry, a card and the page behind them: access role + company feature + industry profile + profile-hidden list. */
export function isSettingsItemVisible(i: SettingsItem, flags: SettingsFlags): boolean {
  if (flags.hiddenHrefs?.includes(i.href)) return false
  // A topic page is shown when at least one of its cards is.
  if (i.cards) return i.cards.some((h) => { const c = findItem(h); return !!c && isSettingsItemVisible(c, flags) })
  const ok = (a: SettingsAccess) =>
    a === 'leadership' || (a === 'cost' && flags.canCost) || (a === 'payroll' && flags.canPayroll) || (a === 'superuser' && flags.canSuperuser) || (a === 'workAreas' && flags.canWorkAreas) || (a === 'owner' && !!flags.canOwner) || (a === 'superAdmin' && !!flags.canSuperAdmin) || (a === 'planTemplates' && !!flags.canPlanTemplates) || (a === 'formTemplates' && !!flags.canFormTemplates) || (a === 'jobProfit' && !!flags.canJobProfit)
  return ok(i.access) && (!i.feature || flags.features?.[i.feature] !== false) && (!i.anyFeature || !flags.features || i.anyFeature.some((f) => flags.features?.[f] !== false)) && (!i.profile || flags.profileId === i.profile)
}

/** The company's word for subcontractors and its own descriptions (industry profile; roofing = "Subcontractors", unchanged). */
function wordSettingsItem(i: SettingsItem, flags: SettingsFlags): SettingsItem {
  const own = flags.text?.[i.href]
  const named = i.href === '/admin/subs' && flags.terms ? { ...i, title: flags.terms.subs } : i
  const worded = own ? { ...named, description: own } : named
  if (!i.cards) return worded
  // A topic page lists only the cards THIS viewer can open, and is found by any of their words.
  const seen = i.cards.map(findItem).filter((c): c is SettingsItem => !!c && isSettingsItemVisible(c, flags)).map((c) => wordSettingsItem(c, flags))
  const hay = (c: SettingsItem) => `${c.title} ${c.description} ${c.keywords ?? ''}`
  return {
    ...worded,
    description: own ?? seen.map((c) => c.title).join(', '),
    keywords: [i.keywords, ...seen.map(hay)].filter(Boolean).join(' '),
    cardLinks: seen.map((c) => ({ title: c.title, href: c.href, hay: hay(c).toLowerCase() })),
  }
}

/** One hub entry or card, wording applied, or null when this viewer may not open it (used by the /admin/s/<page> pages). */
export function visibleSettingsItem(href: string, flags: SettingsFlags): SettingsItem | null {
  const item = findItem(href)
  return item && isSettingsItemVisible(item, flags) ? wordSettingsItem(item, flags) : null
}

export function visibleSettingsGroups(flags: SettingsFlags): SettingsGroup[] {
  return SETTINGS_GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => isSettingsItemVisible(i, flags)).map((i) => wordSettingsItem(i, flags)) })).filter((g) => g.items.length > 0)
}

/** Every entry a viewer can reach from the menu: the entries themselves plus the cards inside their pages. */
export const reachableSettingsHrefs = (groups: SettingsGroup[]): string[] => groups.flatMap((g) => g.items.flatMap((i) => [i.href, ...(i.cardLinks ?? []).map((c) => c.href)]))

/**
 * Case-insensitive match on title, description and keywords; every word must match somewhere.
 * A topic page found only through one card's words opens that card (`page#card`); found by its own title it opens the page.
 */
export function filterSettingsGroups(groups: SettingsGroup[], query: string): SettingsGroup[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return groups
  return groups
    .map((g) => ({
      ...g,
      items: g.items
        .filter((i) => words.every((w) => `${i.title} ${i.description} ${i.keywords ?? ''} ${g.title}`.toLowerCase().includes(w)))
        .map((i) => {
          const own = `${i.title} ${g.title}`.toLowerCase()
          if (!i.cardLinks || words.every((w) => own.includes(w))) return i
          const card = i.cardLinks.find((c) => words.every((w) => c.hay.includes(w)))
          return card ? { ...i, href: card.href } : i
        }),
    }))
    .filter((g) => g.items.length > 0)
}
