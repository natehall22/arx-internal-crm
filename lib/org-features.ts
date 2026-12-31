/**
 * Per-company feature switches — the ONE reader. Stored as booleans under `orgs.settings.features`
 * (`{ canvassing: false, … }`), written ONLY by PATCH /api/admin/settings `type: 'features'` (super admins) through
 * `mergeOrgSettings` with path ['features'].
 *
 * Defaults come from the company's industry profile (`settings.profile`, lib/industry-profiles.ts; a saved switch always
 * wins), else the feature's own default: ON (`defaultOn` left out), so an org with no `features` key (the original company
 * today) behaves exactly as before with zero data changes. A feature with `defaultOn: false` (a new module the original
 * company never had, e.g. service plans) is the reverse: only an explicit `true` (saved, or from the profile) turns it
 * on. Turning a feature off hides its entry points (nav,
 * settings links, pages → 404, key API routes → 403); it never deletes data and never changes how anything is
 * computed — turning it back on shows everything as it was.
 *
 * ENTITLEMENTS (the plan): which modules a company is ALLOWED are set outside the company, by the platform owner, in the
 * server-only column `orgs.plan_entitlements` (feature key → boolean; guard trigger, migration 202611270010; written only by
 * /api/support/plans). A feature is ON only if entitled AND the company's own switch (or profile default) is on. NULL column
 * = everything allowed (the original company and every existing company, no data change). A map with a key left out = not
 * entitled (a module added later is never granted by accident), EXCEPT the parts every company already had before they got a
 * switch (`hadBefore`: payroll, job costs, full reports): a saved plan written before the switch existed keeps them. Not entitled = OFF everywhere, exactly like a company
 * switching it off; data is never deleted. Entitlements are NEVER read from `orgs.settings` (a company writes that), only
 * passed in by the loaders below from the column.
 *
 * Client-safe (types only from supabase). Server pages / API routes use `lib/org-features-server.ts`, which reads
 * through `loadOrgFeatures` here; client components get the resolved map from `/api/me/effective-permissions`
 * (`flags.features`, hook `useOrgFeatures`).
 */
import { oncePerRequest } from '@/lib/per-request'
import type { SupabaseClient } from '@supabase/supabase-js'

import { INDUSTRY_PROFILES, storedProfileId } from '@/lib/industry-profiles'
import { isMissingColumn } from '@/lib/supabase/errors'
import { AI_ADDON_NAME } from '@/lib/product'

export const ORG_FEATURES_SETTINGS_KEY = 'features'

/** Feature key → what an owner sees on the switch screen (plain words; order = screen order). */
export const ORG_FEATURE_DEFS = {
  canvassing: {
    label: 'Door knocking (Canvass app)',
    description: 'The Canvass map for reps, pins and canvass work areas. The roof-age and storm layers are separate switches below.',
  },
  canvassRoofAge: {
    label: 'Roof-age layer (Canvass map)',
    description: 'Colors homes on the Canvass map by estimated roof age, from county records. Needs Door knocking.',
    requires: 'canvassing',
  },
  canvassSolar: {
    label: 'Solar panel layer (Canvass map)',
    description: 'Homes with solar panels on the Canvass map, to check and mark for the solar mailer. Needs Door knocking.',
    requires: 'canvassing',
  },
  canvassWeather: {
    label: 'Storm and hail layer (Canvass map)',
    description: 'Recent hail and wind reports and warnings on the Canvass map, with the storm card on a pin. Needs Door knocking. Storm alerts on deals are a separate switch.',
    requires: 'canvassing',
  },
  insurance: {
    label: 'Insurance claims',
    description: 'Insurance job source, claim stage and claim number on jobs, insurance agreements, and the Insurance call list.',
  },
  roofMeasure: {
    label: 'Roof & exterior measuring',
    description: 'The satellite roof measure tool, “Load roof”, exterior measure (phone LiDAR and photos), and the website instant roof estimate.',
  },
  incentives: {
    label: 'Sisu incentives',
    description: 'Heats, badges, leaderboard, accountability goals and the Incentives page. Setter ramp (pay) and bonus approval (Money → Bonuses) stay.',
  },
  stormAlerts: {
    label: 'Storm alerts',
    description: 'Hail and wind hits matched to your deals and customers, the Storm call list, and the storm list in the morning email.',
  },
  squaresPricing: {
    label: 'Roof squares pricing',
    description: 'Pricing by the roofing square (100 sq ft) and the waste-factor step in proposals and the price book.',
  },
  servicePlans: {
    label: 'Service plans (recurring visits)',
    description: 'Recurring service for a property (weekly mowing, monthly cleaning) with seasons, visits put on the calendar automatically, the Visits schedule and the crew phone list.',
    defaultOn: false,
  },
  timeTracking: {
    label: 'Crew time clock',
    description: 'In-house crews clock in and out on their phone (one tap for the whole crew), staff clock in on the job page, and hours go to payroll and job labor cost. Subcontractors never see a clock.',
    defaultOn: false,
  },
  hourlyBilling: {
    label: 'Hourly billing (time & materials)',
    description: 'Bill a job or a plan by the hour: crew and machine hours from the time clock (or typed for subs) become invoice lines after your rounding and minimum rules, on the Hours to bill screen.',
    defaultOn: false,
  },
  projectTools: {
    label: 'Project tools (budgets, selections, schedule, daily log)',
    description: 'Budget vs actual by cost code on each job, customer selections with allowances (overages become signed change orders), a stage schedule you can start from a template, and a one-tap daily log with photos.',
    defaultOn: false,
  },
  fundingPlan: {
    label: 'Funding plan (bank draws and held money)',
    description: 'Who pays for each job (buyer, bank, investor), the draws, what the bank holds back, and which invoice each piece became. Also adds “added days” and “who pays” to change orders. Needs Project tools.',
    defaultOn: false,
    requires: 'projectTools',
  },
  tradePapers: {
    label: 'Trade partner papers',
    description: 'Insurance, workers’ comp, license and W-9 for each crew and subcontractor, with a copy of each paper. You get a warning when you schedule a crew on a job or a work order and a date has run out. An owner can choose to stop it instead.',
  },
  masterInvoices: {
    label: 'Master invoices (bill finished jobs together)',
    description: 'For builders: one invoice for several finished houses, with each house\'s job number, lot and PO on its own line, one email, and one payment divided over the houses. Each house keeps its own invoice underneath.',
    defaultOn: false,
  },
  onlinePayments: {
    label: 'Online payments (Stripe)',
    description: 'Customers pay invoices and deposits by card or bank from a link, save a card for automatic payments on service plans, and payments are recorded on their own. Money goes to your own Stripe account.',
    defaultOn: false,
  },
  quickbooks: {
    label: 'QuickBooks',
    description: 'Connect your own QuickBooks Online company so sales, payments and bills can flow to your bookkeeper. Connecting does not send anything by itself.',
    defaultOn: false,
  },
  customerMessages: {
    label: 'Automatic customer emails',
    description: 'Visit reminders, “on the way” and “done” emails, quote follow-ups and invoice reminders, sent on their own. Each one is turned on separately in Settings → Customer messages.',
    defaultOn: false,
  },
  texting: {
    label: 'Text messages (two-way)',
    description: 'Text your customers from the company’s own local number: reminders and “on the way” texts on their own, and staff can text a customer from their file. Customers’ replies land in the same conversation. Needs a registered number and the customer’s OK to text (Settings → Texting).',
    defaultOn: false,
  },
  aiTasks: {
    label: 'AI helpers in the CRM',
    description: '“Summarize notes”, the AI crew briefing, the AI exterior photo scan and the AI estimate draft. Spending has a monthly limit per company.',
  },
  aiConnector: {
    label: 'AI connector (Claude, ChatGPT)',
    description: 'People can connect their own AI app to look things up in the CRM as themselves. By default read-only; the AI sees only what that person can see, and every request is logged.',
    defaultOn: false,
  },
  aiConnectorWrites: {
    label: 'AI can make changes',
    description: 'Lets connected AI apps PROPOSE changes (add a note, log a call, add a lead or customer, schedule a visit, add a cost, start a draft invoice or order). The person sees exactly what will change and confirms it first; nothing is sent, paid, deleted or approved. Needs the AI connector on, and each person must also allow it when they connect.',
    defaultOn: false,
  },
  // Paid add-on, priced per company (never per person; owner 2026-12-22). The price is the owner's call: none in code.
  aiInsights: {
    label: `${AI_ADDON_NAME} (AI insights)`,
    description: `${AI_ADDON_NAME}: suggests where to market or knock doors when work gathers in one area, and gives connected AI apps more look-ups: those areas, what needs doing today, a development’s lots with their notes and problems, and revenue by service and lead source. Each person still sees only what they can see in the CRM; money needs the financials permission. Needs the AI connector on.`,
    defaultOn: false,
    requires: 'aiConnector',
    // The platform owner decides it per company (owner 2026-12-22): only the plan, never the company's own switch; a NULL plan = off.
    platformOnly: true,
  },
  customerPortal: {
    label: 'Customer portal',
    description: 'Customers sign in with a link emailed to them and see their own visits, invoices, quotes, shared documents and plan, pay, and message you. Nothing internal is ever shown.',
    defaultOn: false,
  },
  areaMeasure: {
    label: 'Measure yard (lawn & bed areas)',
    description: 'Draw lawns, beds, cut-outs and edging on the satellite photo of a property to get square feet, acres, feet of edging and an estimate of mulch or pine straw. Saved to the customer or lead with the older measurements kept.',
    defaultOn: false,
  },
  gutterMeasure: {
    label: 'Measure gutters',
    description: 'Trace gutter runs on the satellite photo of a house: feet per run, corners and downspouts. Saved to the deal or lead, put on a quote with your own gutter price, and shown to the crew.',
    defaultOn: false,
  },
  reminders: {
    label: 'Reminders (assign a follow-up)',
    description: 'Tasks: a “New task” button on Today and a “Tasks” button on jobs, customers and referral partners — type it, pick a person and a day, and they get a bell, a line on their Today screen, and another bell that morning. Owners and office see everyone’s.',
    defaultOn: false,
  },
  equipment: {
    label: 'Fleet & equipment',
    description: 'Your trucks, trailers, machines and tools: which crew or person has each one, service by date, miles or hours, registration and insurance reminders, and problems the crew reports from their day page. Status updates itself; due items and problems land in Tasks and on Today.',
    defaultOn: false,
  },
  inventory: {
    label: 'Inventory',
    description: 'Items you keep in stock with a counted amount, a low-stock level and the usual vendor. Low stock shows on Today and one tap makes a restock list to send your vendor, plus a task to place the order.',
    defaultOn: false,
  },
  materialOrdering: {
    label: 'Materials ordering step',
    description: 'The “Ordering materials” stage on the job board, the Start Materials / Mark Ordered buttons and the “Order materials” next step. Turn off for work with no supplier orders (mowing, grading): jobs go from Sold straight to Scheduled.',
  },
  softWash: {
    label: 'Soft wash sold at the door',
    description: 'Reps sell a one-visit siding soft wash from a house on the canvass map: they pick the wash day from your soft wash sub\'s open days, the homeowner signs with a finger on the rep\'s phone, and the visit goes on the sub\'s crew list. Set it up in Settings → Jobs & plans → Soft wash at the door.',
    defaultOn: false,
    requires: 'servicePlans',
  },
  lateRolls: {
    label: 'Roll late jobs and count rolls',
    description: 'A Roll button on a job whose crew day passed (asks how many days are left), moving unfinished work later counts as a roll, “Rolled 3×” with its history and a filter on Jobs, and rolls skip company holidays. Needs service plans.',
    defaultOn: false,
    requires: 'servicePlans',
  },
  // The three below were part of the app for everyone until the plans (2026-12-28): `hadBefore` keeps them for a saved plan with no answer.
  payroll: {
    label: 'Payroll & commissions',
    description: 'Pay weeks, commissions, bonuses, pay plans, My pay and pay emails. Off hides them; what people have earned keeps being recorded and is there when it is turned back on.',
    hadBefore: true,
  },
  jobCosts: {
    label: 'Job costs, profit & purchase orders',
    description: 'What each job costs and makes, the Job profit page, purchase orders, supplier bills and supplier orders. Off hides them; costs already recorded are kept.',
    hadBefore: true,
  },
  tradeBills: {
    label: 'Supplier bills',
    description: 'One page to type in supplier bills and see what you owe, and on each job: when a bill is due, whether it is OK to pay, what was paid and with which check, what is held back, and the lien waiver. Bills due show on Today. It keeps a record only: no money moves. With Project tools on, the budget also shows ordered, billed, paid and left.',
    defaultOn: false,
    requires: 'jobCosts',
  },
  fullReports: {
    label: 'Full reports & goals',
    description: 'Every report, saved and emailed reports, the forecast, team coaching, labor hours and goals. Off leaves the basic reports: sales, leads, pipeline, appointments, money billed and collected, unpaid invoices and jobs.',
    hadBefore: true,
  },
  quoteApproval: {
    label: 'Online quote approval',
    description: 'Send customers a quote link: they check the optional items, watch the total and tax update, approve with their name, and pay a deposit by card. An approved quote becomes the signed sale.',
    defaultOn: false,
  },
} as const satisfies Record<string, { label: string; description: string; defaultOn?: boolean; requires?: string; platformOnly?: boolean; hadBefore?: boolean }>

export type OrgFeature = keyof typeof ORG_FEATURE_DEFS
export type OrgFeatures = Record<OrgFeature, boolean>

export const ORG_FEATURE_KEYS = Object.keys(ORG_FEATURE_DEFS) as OrgFeature[]

export function isOrgFeature(v: unknown): v is OrgFeature {
  return typeof v === 'string' && (ORG_FEATURE_KEYS as string[]).includes(v)
}

/**
 * The feature this one depends on (`requires` in its definition), if any. A dependent feature is ON only while the feature it
 * requires is ON, whatever is saved for it — enforced once, in `resolveOrgFeatures`, so every gate, hook and API sees it.
 */
export function featureRequires(k: OrgFeature): OrgFeature | null {
  const r = (ORG_FEATURE_DEFS[k] as { requires?: string }).requires
  return r && isOrgFeature(r) ? r : null
}

/**
 * A feature only the platform owner (Support → Plans) turns on or off: the plan's yes/no decides it outright (entitled = on,
 * not entitled = off) and a missing plan (NULL) means OFF — for these features only. The company never sees a switch for it and
 * the settings save refuses it. Today: the AI insights add-on (`aiInsights`).
 */
export function featurePlatformOnly(k: OrgFeature): boolean {
  return (ORG_FEATURE_DEFS[k] as { platformOnly?: boolean }).platformOnly === true
}

/**
 * A part of the app every company had before it became a switch: a saved plan that does not mention it still includes it (only an
 * explicit answer takes it away). An EMPTY plan (`{}`: a company half made, or a plan that could not be read) includes nothing.
 */
export function featureHadBefore(k: OrgFeature): boolean {
  return (ORG_FEATURE_DEFS[k] as { hadBefore?: boolean }).hadBefore === true
}

/** A feature's value when nothing is stored for it: ON unless its definition says `defaultOn: false`. */
export function featureDefaultOn(k: OrgFeature): boolean {
  return (ORG_FEATURE_DEFS[k] as { defaultOn?: boolean }).defaultOn !== false
}

/** What an org with nothing stored gets: every feature at its default (all ON except the `defaultOn: false` ones). */
export const DEFAULT_ORG_FEATURES: Readonly<OrgFeatures> = Object.freeze(
  Object.fromEntries(ORG_FEATURE_KEYS.map((k) => [k, featureDefaultOn(k)])) as OrgFeatures
)

/** One stored / sent value → the feature's state: a boolean wins, anything else is the default. */
function featureValue(k: OrgFeature, v: unknown): boolean {
  return typeof v === 'boolean' ? v : featureDefaultOn(k)
}

function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

/**
 * Pure: the plan. `raw` = the `orgs.plan_entitlements` value. NULL / missing / not an object = everything entitled.
 * An object = only the keys that are exactly `true` are entitled (a missing key or any other value is not), plus a missing
 * `featureHadBefore` key when the plan says anything at all.
 */
export function resolveOrgEntitlements(raw: unknown): OrgFeatures {
  // NULL plan = every module allowed, EXCEPT the platform-only ones (featurePlatformOnly), which need an explicit `true`.
  if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) return Object.fromEntries(ORG_FEATURE_KEYS.map((k) => [k, !featurePlatformOnly(k)])) as OrgFeatures
  const o = raw as Record<string, unknown>
  const saved = Object.keys(o).length > 0
  return Object.fromEntries(ORG_FEATURE_KEYS.map((k) => [k, o[k] === true || (saved && featureHadBefore(k) && !(k in o))])) as OrgFeatures
}

/**
 * Pure: the feature map from either the whole `orgs.settings` object or the `features` object itself
 * (`{ features: … }` / `{ profile: … }` = the whole settings). Order: the company's own saved switch (a boolean) wins,
 * else the industry profile's default (`settings.profile`, lib/industry-profiles.ts), else the feature's own default
 * (`featureDefaultOn`). With no profile stored the default is roofing, which sets none — so only an explicit `false`
 * turns an original feature off, exactly as before, and a `defaultOn: false` module (service plans) stays off.
 * Unknown keys are ignored. `entitlements` = the `orgs.plan_entitlements` column value (never part of `stored`): a feature the
 * plan does not include is OFF whatever the company switch says. Omitted/NULL = all entitled.
 */
export function resolveOrgFeatures(stored: unknown, entitlements?: unknown): OrgFeatures {
  const obj = asObject(stored)
  const whole = ORG_FEATURES_SETTINGS_KEY in obj || 'profile' in obj
  const features = whole ? asObject(obj[ORG_FEATURES_SETTINGS_KEY]) : obj
  const defaults = INDUSTRY_PROFILES[storedProfileId(whole ? obj : null)].features
  const out = { ...DEFAULT_ORG_FEATURES }
  for (const k of ORG_FEATURE_KEYS) {
    const own = features[k]
    const profileDefault = defaults[k]
    // Profile key left out = the feature's own default (NOT always ON): a `defaultOn: false` module stays off for roofing.
    out[k] = typeof own === 'boolean' ? own : typeof profileDefault === 'boolean' ? profileDefault : featureDefaultOn(k)
  }
  const plan = resolveOrgEntitlements(entitlements)
  for (const k of ORG_FEATURE_KEYS) if (!plan[k]) out[k] = false
  // Platform-only features: the plan alone decides (the company's saved switch and the profile are ignored).
  for (const k of ORG_FEATURE_KEYS) if (featurePlatformOnly(k)) out[k] = plan[k]
  // A dependent feature (the Canvass map layers) follows the feature it needs: off there = off here. The saved switch is kept.
  for (const k of ORG_FEATURE_KEYS) {
    const needs = featureRequires(k)
    if (needs && !out[needs]) out[k] = false
  }
  return out
}

/** Pure: does the plan include this feature AND the one it needs (a map layer without door knocking is not usable)? */
export function planIncludes(entitled: OrgFeatures, k: OrgFeature): boolean {
  const needs = featureRequires(k)
  return entitled[k] && (!needs || entitled[needs])
}

/** Pure: a feature map that came over the wire (or is missing) → a full map, missing keys at their default. */
export function coerceOrgFeatures(v: unknown): OrgFeatures {
  const obj = asObject(v)
  const out = { ...DEFAULT_ORG_FEATURES }
  for (const k of ORG_FEATURE_KEYS) out[k] = featureValue(k, obj[k])
  return out
}

/** A save from the switch screen: `{ features: { canvassing: false } }` → keys to merge, or why not. */
export function parseOrgFeaturesPatch(body: unknown): { set: Partial<OrgFeatures> } | { error: string } {
  const patch = asObject(asObject(body).features)
  const set: Partial<OrgFeatures> = {}
  for (const [k, v] of Object.entries(patch)) {
    if (!isOrgFeature(k)) return { error: `Unknown feature: ${k}` }
    if (featurePlatformOnly(k)) return { error: `${ORG_FEATURE_DEFS[k].label} is turned on or off by support, not from this screen. Contact support to change it.` }
    if (typeof v !== 'boolean') return { error: `${ORG_FEATURE_DEFS[k].label} must be on or off` }
    set[k] = v
  }
  if (Object.keys(set).length === 0) return { error: 'Nothing to save' }
  return { set }
}

/**
 * The one read of what the feature map (and lib/org-profile.ts) needs: `settings.features` + `settings.profile`, returned
 * as a whole-settings-shaped object, plus the plan column as `entitlements` (NULL = all entitled). Pass `.entitlements` to
 * the resolvers as their second argument: it is never read from inside the settings object. Before migration
 * 202611270010 the column is missing and the plan is NULL (everything allowed). Throws on any other read error.
 */
let warnedNoPlanColumn = false
export async function readOrgFeatureSettings(client: SupabaseClient, orgId: string): Promise<{ features: unknown; profile?: unknown; terms?: unknown; entitlements: unknown }> {
  return oncePerRequest(client, `features|${orgId}`, () => readOrgFeatureSettingsRow(client, orgId))
}

async function readOrgFeatureSettingsRow(client: SupabaseClient, orgId: string): Promise<{ features: unknown; profile?: unknown; terms?: unknown; entitlements: unknown }> {
  const base = 'features:settings->features, profile:settings->profile, terms:settings->terms'
  let res = await client.from('orgs').select(`${base}, entitlements:plan_entitlements`).eq('id', orgId).maybeSingle()
  if (isMissingColumn(res.error, 'plan_entitlements')) {
    if (!warnedNoPlanColumn) {
      warnedNoPlanColumn = true
      console.warn('[PLAN] orgs.plan_entitlements does not exist yet (migration 202611270010 not applied): plans are not enforced, every module allowed')
    }
    res = await client.from('orgs').select(base).eq('id', orgId).maybeSingle()
  }
  if (res.error) throw res.error
  const row = (res.data ?? {}) as { features?: unknown; profile?: unknown; terms?: unknown; entitlements?: unknown }
  const entitlements = row.entitlements ?? null
  // The company's own words (lib/org-profile.ts companyTerms); absent when nothing is stored, so the result is unchanged.
  const terms = row.terms == null ? {} : { terms: row.terms }
  return row.profile == null ? { features: row.features ?? {}, ...terms, entitlements } : { features: row.features ?? {}, profile: row.profile, ...terms, entitlements }
}

/** Load an org's plan (`orgs.plan_entitlements` resolved: every feature true/false). Throws on a read error (callers decide). */
export async function loadOrgEntitlements(client: SupabaseClient, orgId: string): Promise<OrgFeatures> {
  return resolveOrgEntitlements((await readOrgFeatureSettings(client, orgId)).entitlements)
}

type StoredFeatureSettings = Omit<Awaited<ReturnType<typeof readOrgFeatureSettings>>, 'entitlements'>
/** `planRead` false = the plan could not be read: a feature that is off may be on, so never tell anyone their company does not have it. */
export type LoadedFeatureSettings = { settings: StoredFeatureSettings | null; entitlements: unknown; planRead: boolean }

/**
 * THE one safe load of a company's switches, profile and plan, for `loadOrgFeatures` below and `loadOrgProfile` (lib/org-profile.ts):
 * one retry, then a roofing company (or one with no profile stored: the original company) keeps its normal defaults and any other
 * company fails closed. Never throws. The plan column not existing yet (migration 202611270010 not applied) is "no plan system yet" =
 * plan NULL = everything allowed, not a failure (`readOrgFeatureSettings` answers it).
 */
export async function loadFeatureSettings(client: SupabaseClient, orgId: string): Promise<LoadedFeatureSettings> {
  try {
    let s
    try {
      s = await readOrgFeatureSettings(client, orgId)
    } catch (first) {
      // One quick retry: a transient read error (a dropped connection, a 503) must not switch every module off for the request.
      console.error('[PLAN] features/plan read failed, retrying once', orgId, first)
      await new Promise((resolve) => setTimeout(resolve, 150))
      s = await readOrgFeatureSettings(client, orgId)
    }
    const { entitlements, ...settings } = s
    return { settings, entitlements, planRead: true }
  } catch (e) {
    // FAIL CLOSED (after the one retry above): if the plan cannot be read we cannot know what the company is entitled to, so every
    // plan-governed module is treated as not entitled (a transient error must never hand out paid modules).
    console.error('[PLAN] org features/plan not readable', orgId, e)
    // A roofing company keeps its normal defaults, so insurance outcomes, canvassing and the Sit column do not vanish on a blip.
    // Any other profile keeps its own words (its settings are returned) with every module closed; a profile that cannot be read either fails closed.
    try {
      const res = await client.from('orgs').select('features:settings->features, profile:settings->profile').eq('id', orgId).maybeSingle()
      if (!res.error) {
        const row = (res.data ?? {}) as { features?: unknown; profile?: unknown }
        const stored = row.profile == null ? { features: row.features ?? {} } : { features: row.features ?? {}, profile: row.profile }
        return { settings: stored, entitlements: storedProfileId(stored) === 'roofing' ? null : {}, planRead: false }
      }
    } catch {
      /* fall through to closed */
    }
    return { settings: null, entitlements: {}, planRead: false }
  }
}

/** Load an org's features (see `loadFeatureSettings`). `entitled` = the plan; missing = it could not be read (never say "not in your plan" then). */
export async function loadOrgFeaturesAndProfile(client: SupabaseClient, orgId: string | null | undefined): Promise<{ features: OrgFeatures; profileId: string | null; entitled?: OrgFeatures }> {
  if (!orgId) return { features: { ...DEFAULT_ORG_FEATURES }, profileId: null }
  const { settings, entitlements, planRead } = await loadFeatureSettings(client, orgId)
  return {
    features: resolveOrgFeatures(settings ?? {}, entitlements),
    profileId: settings ? storedProfileId(settings) : null,
    ...(planRead ? { entitled: resolveOrgEntitlements(entitlements) } : {}),
  }
}

/** Said when a part of the app is refused only because the plan could not be read. */
export const PLAN_UNREAD_MESSAGE = 'We could not check what your company has turned on. Try again in a minute.'

export async function loadOrgFeatures(client: SupabaseClient, orgId: string | null | undefined): Promise<OrgFeatures> {
  return (await loadOrgFeaturesAndProfile(client, orgId)).features
}

/** Job / opportunity columns that only mean something for insurance work (PATCH allow-lists in ops jobs + opportunities). */
export const INSURANCE_PATCH_FIELDS: readonly string[] = [
  'insurance_stage',
  'acv_amount',
  'depreciation_amount',
  'supplement_amount',
  'claim_number',
  'insurance_company',
  'adjuster_name',
  'adjuster_phone',
]

/**
 * Pure: the insurance fields a PATCH body tries to SET (a value other than null/''), plus `job_source` when it is set
 * to 'insurance'. Clearing a field or setting job_source 'retail' is always allowed, so turning Insurance off never
 * blocks cleaning old data up.
 */
export function insuranceFieldsSetInPatch(body: unknown): string[] {
  const b = asObject(body)
  const hits = INSURANCE_PATCH_FIELDS.filter((k) => k in b && b[k] !== null && b[k] !== '')
  if (b.job_source === 'insurance') hits.unshift('job_source')
  return hits
}

/** Report datasets that belong to one feature (lib/reporting/catalog.ts keys): hidden from Reports when it is off. */
export const FEATURE_REPORT_DATASETS: Readonly<Partial<Record<OrgFeature, readonly string[]>>> = {
  // Sits and Inspections set are door-knocking / inspection measures: a company that does not knock doors never sees them.
  canvassing: ['canvass_doors', 'sits', 'inspection_sets'],
  roofMeasure: ['instant_estimate_accuracy'],
  servicePlans: ['visits'],
  timeTracking: ['time'],
  payroll: ['payroll_lines'],
  jobCosts: ['job_costs', 'division_pnl'],
  quoteApproval: ['recurring_sales'],
  insurance: ['insurance_claims', 'insurance_stage_history'],
}

/**
 * Report datasets that need AT LEAST ONE of several features (shown when any is on, hidden when all are off). Profit by division
 * is for companies with more than one line of work to compare: service plans or project tools. Roofing has neither on.
 */
export const REPORT_DATASETS_NEEDING_ANY_FEATURE: Readonly<Record<string, readonly OrgFeature[]>> = {
  division_pnl: ['servicePlans', 'projectTools'],
}

/** Columns of a dataset everyone keeps that belong to one feature: hidden from the list, and refused in a report, when it is off. */
export const FEATURE_REPORT_COLUMNS: Readonly<Partial<Record<OrgFeature, Readonly<Record<string, readonly string[]>>>>> = {
  jobCosts: { jobs: ['cost_total', 'profit_before_commission', 'profit_so_far', 'cost_state', 'price_finished', 'no_costs'] },
}

/** Pure: is this column of a report hidden because its feature is off? */
export function reportColumnHidden(datasetKey: string, column: string, features: OrgFeatures): boolean {
  return ORG_FEATURE_KEYS.some((f) => !features[f] && (FEATURE_REPORT_COLUMNS[f]?.[datasetKey] ?? []).includes(column))
}

/** Pure: is this report dataset hidden because the company switched its feature off? */
export function reportDatasetHidden(datasetKey: string, features: OrgFeatures): boolean {
  if (ORG_FEATURE_KEYS.some((f) => !features[f] && (FEATURE_REPORT_DATASETS[f] ?? []).includes(datasetKey))) return true
  const any = REPORT_DATASETS_NEEDING_ANY_FEATURE[datasetKey]
  return !!any && !any.some((f) => features[f])
}
