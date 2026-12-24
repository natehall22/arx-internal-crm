/**
 * The ONE resolver for a company's industry profile (lib/industry-profiles.ts) merged with its own settings.
 * Client-safe (types only from supabase). Layers, lowest first: core app → industry profile → company settings.
 *
 * - Feature switches: `resolveOrgFeatures` (lib/org-features.ts) already applies profile defaults + saved switches; this
 *   module returns that same map, never a second rule.
 * - Words: `t(resolved, 'job')` (or `resolved.terms.job`). Roofing = today's words.
 * - Nav order / hidden pages, Today cards, price book add-on lists, starter reports: from the profile.
 *
 * Stored: `orgs.settings.profile = { id, version }`, written only by `applyIndustryProfile` (lib/org-profile-server.ts)
 * and the company seed, through mergeOrgSettings path ['profile']. Nothing stored (the original company) = roofing.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import {
  BASE_TERMS,
  DEFAULT_INDUSTRY_PROFILE,
  INDUSTRY_PROFILES,
  storedProfileId,
  type IndustryProfile,
  type IndustryProfileId,
  type NavSectionId,
  type PricebookProfile,
  type ReportsOverviewProfile,
  type TermKey,
  type Terms,
  type TodayProfile,
} from '@/lib/industry-profiles'
import { readOrgFeatureSettings, resolveOrgFeatures, type OrgFeatures } from '@/lib/org-features'

export const ORG_PROFILE_SETTINGS_KEY = 'profile'

export type ResolvedOrgProfile = {
  id: IndustryProfileId
  label: string
  /** The current definition's version. */
  version: number
  /** The version the company applied (null = nothing stored, i.e. roofing by default). */
  storedVersion: number | null
  /**
   * A stored profile id this build doesn't know (a removed/renamed profile, a typo in data). The company then runs on
   * roofing defaults (today's app) and the switch screen says so and lets the owner pick one. null = known or nothing stored.
   */
  unknownStoredId: string | null
  features: OrgFeatures
  terms: Terms
  nav: { order: readonly NavSectionId[]; hidden: readonly string[]; phoneTabs?: readonly NavSectionId[] }
  today: TodayProfile
  pricebook: PricebookProfile
  starterReports: readonly string[] | null
  reportsOverview: ReportsOverviewProfile | null
  hiddenLeadSources: readonly string[]
  outcomeText: NonNullable<IndustryProfile['outcomeText']>
  dispositionText: Readonly<Record<string, string>>
  settingsHidden: readonly string[]
  settingsText: Readonly<Record<string, string>>
  /** The dashboard's starting cards; null = the classic dashboard (lib/dashboard-cards.ts). */
  dashboard: { cards: readonly string[] | null }
}

function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

/**
 * Words a company sets for itself, on top of its profile (`orgs.settings.terms`, one flat key per word, written only by
 * `/api/admin/settings` type 'agreement_name' through mergeOrgSettings path ['terms']). Only `agreement` for now.
 * A stored value that fails `cleanAgreementName` is ignored (the profile word is used).
 */
export const COMPANY_TERMS_SETTINGS_KEY = 'terms'
export const AGREEMENT_NAME_MIN = 3
export const AGREEMENT_NAME_MAX = 40

/**
 * Validate an agreement name: trimmed, inner spaces collapsed, 3–40 characters, plain text (letters, digits, spaces and
 * & ' ’ - . , ( )). null = not acceptable. It lands in PDFs, email subjects, HTML and attachment file names (so no slash).
 */
export function cleanAgreementName(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const s = v.replace(/\s+/g, ' ').trim()
  if (s.length < AGREEMENT_NAME_MIN || s.length > AGREEMENT_NAME_MAX) return null
  if (!/^[A-Za-z0-9 &'’.,()-]+$/.test(s) || !/[A-Za-z]/.test(s)) return null
  return s
}

function companyTerms(s: Record<string, unknown>): Partial<Terms> {
  const name = cleanAgreementName(asObject(s[COMPANY_TERMS_SETTINGS_KEY]).agreement)
  return name ? { agreement: name } : {}
}

/** Pure: profile defaults + the company's own settings (`orgs.settings`, whole object) + the plan (`orgs.plan_entitlements`, see lib/org-features.ts). */
export function resolveOrgProfile(settings: unknown, entitlements?: unknown): ResolvedOrgProfile {
  const s = asObject(settings)
  const id = storedProfileId(s)
  const p: IndustryProfile = INDUSTRY_PROFILES[id]
  const stored = asObject(s[ORG_PROFILE_SETTINGS_KEY])
  const storedVersion = stored.version
  const storedRaw = ORG_PROFILE_SETTINGS_KEY in s && s[ORG_PROFILE_SETTINGS_KEY] != null ? (typeof stored.id === 'string' ? stored.id : String(JSON.stringify(s[ORG_PROFILE_SETTINGS_KEY])).slice(0, 60)) : null
  return {
    id,
    label: p.label,
    version: p.version,
    storedVersion: typeof storedVersion === 'number' && storedRaw === id ? storedVersion : null,
    unknownStoredId: storedRaw !== null && storedRaw !== id ? storedRaw : null,
    // Always the whole-settings form so the profile is applied even when the company saved no switch yet.
    features: resolveOrgFeatures({ features: asObject(s.features), profile: s[ORG_PROFILE_SETTINGS_KEY] ?? null }, entitlements),
    terms: { ...BASE_TERMS, ...p.terms, ...companyTerms(s) },
    nav: p.nav,
    today: p.today,
    pricebook: p.pricebook,
    starterReports: p.starterReports,
    reportsOverview: p.reportsOverview ?? null,
    hiddenLeadSources: p.hiddenLeadSources ?? [],
    outcomeText: p.outcomeText ?? {},
    dispositionText: p.dispositionText ?? {},
    settingsHidden: p.settingsHidden ?? [],
    settingsText: p.settingsText ?? {},
    dashboard: { cards: p.dashboard?.cards ?? null },
  }
}

/**
 * The built-in installation / repair / contingency agreements (lib/contracts/terms.ts) are roofing-install contracts:
 * only the original roofing company offers them. Every other company sends its own agreement from Forms (/signing).
 * Existing signed contracts stay viewable and links already sent keep signing — this only gates creating a new one.
 */
export function builtInContractsAvailable(
  profile: Pick<ResolvedOrgProfile, 'id'> | Pick<ClientOrgProfile, 'id'> | null | undefined,
  /** `usesOriginalCompanyAssets(brand)`: the built-in terms are the original company's own wording (they name it), so any
   *  other company — roofing or not — sends its own agreement. Omitted/unknown = not original (false). */
  original?: boolean
): boolean {
  if ((profile?.id ?? DEFAULT_INDUSTRY_PROFILE) !== 'roofing') return false
  return original === true
}

/**
 * Is a customer's online approval what authorizes the work? Yes when quotes are approved online and no built-in contract is signed
 * after them. `quoteApproval` = the company's switch with its plan applied (`loadOrgFeatures`).
 */
export function approvalAuthorizesWork(profile: Pick<ResolvedOrgProfile, 'id'>, quoteApproval: boolean, original?: boolean): boolean {
  return quoteApproval && !builtInContractsAvailable(profile, original)
}

/** The company's profile hides this page / Settings entry (menu, hub, header shortcut). Roofing hides none. */
export function pageHidden(profile: Pick<ResolvedOrgProfile, 'nav'> | Pick<ClientOrgProfile, 'nav'> | null | undefined, href: string): boolean {
  return profile?.nav.hidden.includes(href) ?? false
}

/**
 * The `opportunities.project_type` a new deal is created with (DB enum: roofing, siding, windows, mixed, plus 'other' from
 * migration 202611300060). Roofing — the original company — stays 'roofing'; every other profile's deals are 'other' (its own
 * trade is the customer's work category, not a roof). Old rows untouched (see the retype data fix).
 */
export function newDealProjectType(profile: Pick<ResolvedOrgProfile, 'id'> | Pick<ClientOrgProfile, 'id'> | null | undefined): 'roofing' | 'other' {
  return (profile?.id ?? DEFAULT_INDUSTRY_PROFILE) === 'roofing' ? 'roofing' : 'other'
}

/**
 * A deal's type as people read it. Roofing: the stored value, as always. Any other profile: deals created before 'other'
 * existed hold 'roofing' (the column default) and new ones hold 'other' — both read as the company's own trade (profile
 * label); a real specific type (siding, windows …) is shown as is.
 */
export function dealTypeLabel(profile: Pick<ResolvedOrgProfile, 'id' | 'label'> | Pick<ClientOrgProfile, 'id' | 'label'> | null | undefined, type: string | null | undefined): string {
  const v = type || ''
  if ((profile?.id ?? DEFAULT_INDUSTRY_PROFILE) === 'roofing') return v
  return !v || v === 'roofing' || v === 'other' ? profile?.label ?? v : v
}

/**
 * Roof-only SECTIONS (opportunity / lead / customer pages). The roofing profile (the original company) always shows them,
 * exactly as before; any other profile shows one only when its feature says so (roof report ← insurance, roof measurements
 * ← roofMeasure) — and callers still show a section that already holds data, so history is never hidden.
 */
export function roofSectionsAvailable(
  profile: Pick<ResolvedOrgProfile, 'id'> | Pick<ClientOrgProfile, 'id'> | null | undefined,
  features: Pick<OrgFeatures, 'insurance' | 'roofMeasure'>
): { roofing: boolean; report: boolean; measurements: boolean } {
  const roofing = (profile?.id ?? DEFAULT_INDUSTRY_PROFILE) === 'roofing'
  return { roofing, report: roofing || features.insurance, measurements: roofing || features.roofMeasure }
}

/** The company's word for an outcome (profile wording, else the one given). Roofing has none: unchanged. */
export function outcomeLabel(profile: Pick<ResolvedOrgProfile, 'outcomeText'> | null | undefined, id: string | null | undefined, fallback: string): string {
  return (id && profile?.outcomeText[id]?.label) || fallback
}

/** Dashboard "Inspections Set" in the company's word (roofing: unchanged). */
export function inspectionsSetLabel(profile: Pick<ResolvedOrgProfile, 'terms'> | null | undefined): string {
  const w = t(profile, 'inspection')
  return w === BASE_TERMS.inspection ? 'Inspections Set' : `${w}s set`
}

/** Dashboard "Sits" (a sit = the customer sat through the inspection): roofing unchanged, others "Visits done". */
export function sitsLabel(profile: Pick<ResolvedOrgProfile, 'terms'> | null | undefined): string {
  return t(profile, 'inspection') === BASE_TERMS.inspection ? 'Sits' : 'Visits done'
}

/** The company's word for a canvass disposition (profile wording, else the one given). */
export function dispositionLabel(profile: Pick<ResolvedOrgProfile, 'dispositionText'> | null | undefined, id: string, fallback: string): string {
  return profile?.dispositionText[id] ?? fallback
}

/**
 * Outcome rows for a company: its own saved list wins untouched; with none saved, the built-ins in the profile's words,
 * and "Insurance follow up" is not offered when insurance is off (kept as a row so old records still read, but inactive).
 */
export function profileOutcomeRows<R extends { id: string; label: string; description: string; active: boolean }>(
  profile: Pick<ResolvedOrgProfile, 'outcomeText' | 'features'>,
  saved: readonly R[] | null | undefined,
  defaults: readonly R[]
): R[] {
  if (Array.isArray(saved) && saved.length > 0) return [...saved]
  return defaults.map((row) => {
    const own = profile.outcomeText[row.id]
    const off = (row.id === 'insurance_follow_up' || row.id === 'waiting_on_insurance') && !profile.features.insurance
    return own || off ? { ...row, ...(own?.label ? { label: own.label } : {}), ...(own?.description ? { description: own.description } : {}), ...(off ? { active: false } : {}) } : row
  })
}

/** Roofing with nothing stored — what a failed read or a missing org gets (today's app). */
export function defaultOrgProfile(): ResolvedOrgProfile {
  return resolveOrgProfile({})
}

/** A word for this company. */
export function t(profile: Pick<ResolvedOrgProfile, 'terms'> | null | undefined, key: TermKey): string {
  return profile?.terms[key] ?? BASE_TERMS[key]
}

/** Load and resolve a company's profile. Never throws: a failed read logs and returns roofing defaults (features fail closed: every module off). */
export async function loadOrgProfile(client: SupabaseClient, orgId: string | null | undefined): Promise<ResolvedOrgProfile> {
  if (!orgId) return defaultOrgProfile()
  try {
    const s = await readOrgFeatureSettings(client, orgId)
    return resolveOrgProfile(s, s.entitlements)
  } catch (e) {
    // Fail closed on the plan: unreadable = no module entitled (profile words/nav stay the roofing defaults).
    console.error('[PLAN] loadOrgProfile: profile/plan not readable, using defaults with every module OFF', orgId, e)
    return resolveOrgProfile({}, {})
  }
}

/** Like `loadOrgProfile`, but a failed read is reported (`ok: false`) so a caller that must fail closed can refuse. */
export async function loadOrgProfileStrict(
  client: SupabaseClient,
  orgId: string | null | undefined
): Promise<{ profile: ResolvedOrgProfile; ok: boolean }> {
  if (!orgId) return { profile: defaultOrgProfile(), ok: false }
  try {
    return { profile: resolveOrgProfile(await readOrgFeatureSettings(client, orgId)), ok: true }
  } catch (e) {
    console.error('loadOrgProfileStrict: profile not readable', orgId, e)
    return { profile: defaultOrgProfile(), ok: false }
  }
}

/* ------------------------------------------------------------------------ *
 * What the client needs (Nav, customer file tabs, price book forms) — sent on /api/me/effective-permissions.
 * ------------------------------------------------------------------------ */

export type ClientOrgProfile = Pick<ResolvedOrgProfile, 'id' | 'label' | 'terms' | 'nav' | 'pricebook' | 'hiddenLeadSources'>

export function clientOrgProfile(p: ResolvedOrgProfile): ClientOrgProfile {
  return { id: p.id, label: p.label, terms: p.terms, nav: p.nav, pricebook: p.pricebook, hiddenLeadSources: p.hiddenLeadSources }
}

/** Pure: a profile that came over the wire (or is missing) → a full one; anything malformed → roofing defaults. */
export function coerceClientOrgProfile(v: unknown): ClientOrgProfile {
  const o = asObject(v)
  const id = storedProfileId({ profile: { id: o.id } })
  // Words / lists always come from this build's definition of that id, so a stale or tampered payload can't inject text.
  // The one company-set word (agreement) is carried only when it passes the same check the save uses.
  const own = cleanAgreementName(asObject(o.terms).agreement)
  const terms = own ? { [COMPANY_TERMS_SETTINGS_KEY]: { agreement: own } } : {}
  return clientOrgProfile(resolveOrgProfile(id === DEFAULT_INDUSTRY_PROFILE ? terms : { profile: { id }, ...terms }))
}

/* ------------------------------------------------------------------------ *
 * Today cards
 * ------------------------------------------------------------------------ */

/** A Today row/queue in the shape lib/today.ts produces (only the text fields are touched). */
type TodayQueueLike = {
  id: string
  title: string
  empty?: string
  items?: ReadonlyArray<{ title: string; ref?: string; detail?: string; note?: string }>
}

/**
 * Pure: apply the profile's Today cards to queues from lib/today.ts — order, hidden, card titles / empty texts (exact
 * roofing wording → profile wording), and the row words: "Job 26-0012" → "<job word> 26-0012", "install <date>" →
 * "<install word> <date>". Roofing (no texts, today's words) returns the queues unchanged.
 */
export function applyTodayProfile<Q extends TodayQueueLike>(queues: readonly Q[], today: TodayProfile, terms: Pick<Terms, 'job' | 'install'> = BASE_TERMS): Q[] {
  const visible = queues.filter((q) => !today.hidden.includes(q.id))
  const rank = (q: Q) => {
    const i = today.order.indexOf(q.id)
    return i === -1 ? today.order.length : i
  }
  // Stable: equal ranks keep loader order.
  const ordered = visible.map((q, i) => ({ q, i })).sort((a, b) => rank(a.q) - rank(b.q) || a.i - b.i).map((x) => x.q)
  const jobWord = terms.job !== BASE_TERMS.job ? terms.job : null
  const installWord = terms.install !== BASE_TERMS.install ? terms.install.toLowerCase() : null
  const rowText = (v: string | undefined) => {
    if (v === undefined) return v
    let out = v
    if (jobWord) out = out.replace(/^Job(?= |$)/, jobWord)
    if (installWord) out = out.replace(/(^|· )install (?=\S)/g, `$1${installWord} `)
    return out
  }
  return ordered.map((q) => {
    if (!jobWord && !installWord && !today.texts[q.title] && !(q.empty && today.texts[q.empty])) return q
    return {
      ...q,
      title: today.texts[q.title] ?? q.title,
      ...(q.empty !== undefined ? { empty: today.texts[q.empty] ?? q.empty } : {}),
      ...(q.items
        ? { items: q.items.map((it) => ({ ...it, title: rowText(it.title)!, ...(it.ref !== undefined ? { ref: rowText(it.ref) } : {}), ...(it.detail !== undefined ? { detail: rowText(it.detail) } : {}), ...(it.note !== undefined ? { note: rowText(it.note) } : {}) })) }
        : {}),
    }
  })
}

/**
 * Wording that is roofing-specific: the roofing profile (and the original company, which resolves to it) keeps its text
 * byte-for-byte, every other profile gets the neutral text. Use where a profile term (`t`) does not exist for the word.
 * The roofing-words guard (scripts/roofing-words-ratchet.mjs) treats the first argument as gated.
 */
export function roofingOr<T>(profile: { id: string } | null | undefined, roofing: T, other: T): T {
  return !profile || profile.id === DEFAULT_INDUSTRY_PROFILE ? roofing : other
}

/** New price-book add-ons: roofing hides them from the customer proposal by default (the original behaviour); every other company lists every line. */
export function defaultShowToCustomer(profile: { id: string } | null | undefined): boolean {
  return roofingOr(profile, false, true)
}

/** The computed roofing materials list (shingles, starter, caps...) belongs to the roofing profile only. Pure. */
export function profileHasRoofMaterials(profile: { id: string } | null | undefined): boolean {
  return roofingOr(profile, true, false)
}

/**
 * Does this company get the roofing materials list? Reads ONLY the stored profile (never the plan), and a failed or
 * missing read answers "yes, roofing": this is display data people act on (live supplier orders), so a blip must
 * not make a sent order look cancellable. Callers in loops read it once and pass it down.
 */
export async function loadHasRoofMaterials(client: SupabaseClient, orgId: string): Promise<boolean> {
  try {
    const res = await client.from('orgs').select('profile:settings->profile').eq('id', orgId).maybeSingle()
    if (res.error || !res.data) return true
    const raw = (res.data as { profile?: unknown }).profile
    return profileHasRoofMaterials({ id: storedProfileId(raw == null ? {} : { profile: raw }) })
  } catch (e) {
    console.error('[materials] profile read failed; keeping the roofing list', orgId, e)
    return true
  }
}
