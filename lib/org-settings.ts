import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * THE per-key writer for `orgs.settings` (Known Redundancy #25). One SQL function, `merge_org_settings` (migration
 * 202611060010), changes only the given keys at one place in settings — the top level (`path: []`) or one nested
 * object (`path: ['brand']`) — inside a single UPDATE, so a concurrent save of another key is never lost.
 * Users: job catch-up (top level), pricing (`/api/admin/pricing` org_settings, top level), brand (`lib/org-brand.ts` saveBrandSettings, path ['brand']), feature switches (`/api/admin/settings` type 'features', path ['features']), industry profile (lib/org-profile-server.ts + company seed, path ['profile']), sales tax (`lib/sales-tax-server.ts` saveSalesTaxSettings, path ['salesTax']), hourly billing rules (`/api/admin/hourly-billing`, path ['hourlyBilling']), service billing choices (`/api/admin/service-billing`, path ['serviceBilling']), default payment terms (`/api/admin/payment-terms`, path ['paymentTerms']), online payments (`lib/online-payments/accounts.ts` saveOnlinePaymentSettings, path ['onlinePayments']), customer messages (`/api/admin/customer-messages`, path ['customerMessages']), quote approval (`/api/admin/quote-approval`, path ['quoteApproval']), signing (`/api/admin/signing`, path ['signing']), work categories (`lib/categories-db.ts` saveCategoryChange, path ['categories']), proposal PDF wording (`/api/admin/proposal-content`, path ['proposalContent']), dashboard cards (`lib/dashboard-cards-server.ts` saveDashboardCards, path ['dashboardCards']), quote price lock (`/api/admin/quote-pricing`, path ['quotePricing']), quote margin / overhead / sod waste / trip rule (`/api/admin/quote-margin`, path ['quoteMargin']), roof measure Load roof version (`/api/admin/roof-measure`, path ['roofMeasure']), door soft wash setup (`/api/admin/soft-wash`, path ['softWash']), gutter measure price item / downspout spacing (`/api/gutter-measure/settings`, path ['gutterMeasure']), Sisu points for work and the last day paid (`lib/sisu-work-points-db.ts`, path ['sisu']), two-step sign-in grace (`/api/admin/two-step` + lib/mfa-server.ts, path ['twoStep']), color coding (`/api/admin/settings` type 'color_coding', path ['colorCoding']), nail box rates (`/api/admin/settings` type 'materials_coverage', path ['materialsOrder']), the company's agreement name (`/api/admin/settings` type 'agreement_name', path ['terms']), (the pay week is NOT written here: SQL payroll_set_pay_week via savePayWeekSchedule, so the setting and the closing of old weeks are one transaction).
 * Until the migration is applied, ONLY a missing function (PGRST202 / 42883) falls back to read → merge → write of
 * the same keys; any other error (permission denied, no such org) is returned.
 */

/** Only "the function does not exist yet" falls back; any other error (e.g. 42501 permission denied) is returned. */
export function isMissingFunction(error: { code?: string; message?: string }): boolean {
  return error.code === 'PGRST202' || error.code === '42883'
}

function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

/** Pure twin of the SQL merge: `target = (target - remove) || set` at `path` (top level or one key); the rest is kept. */
export function mergeSettingsAt(current: unknown, path: string[], set: Record<string, unknown>, remove: string[] = []): Record<string, unknown> {
  if (path.length > 1) throw new Error('mergeSettingsAt: path deeper than one key')
  const settings = asObject(current)
  const target: Record<string, unknown> = { ...asObject(path.length ? settings[path[0]] : settings) }
  for (const k of remove) delete target[k]
  const merged = { ...target, ...set }
  return path.length ? { ...settings, [path[0]]: merged } : merged
}

/**
 * Merge keys at one place in settings ONLY if the company row is still the one that was read (`updated_at`, which a database
 * trigger moves on every update). For a save that builds on what it read: two people at once can't both win.
 */
export async function mergeOrgSettingsIfUnchanged(client: SupabaseClient, orgId: string, read: { settings: unknown; updatedAt: string }, path: string[], set: Record<string, unknown>): Promise<'saved' | 'changed' | { error: string }> {
  const { data, error } = await client
    .from('orgs')
    .update({ settings: mergeSettingsAt(read.settings, path, set) })
    .eq('id', orgId)
    .eq('updated_at', read.updatedAt)
    .select('id')
  if (error) return { error: error.message }
  return (data?.length ?? 0) > 0 ? 'saved' : 'changed'
}

export async function mergeOrgSettings(
  client: SupabaseClient,
  orgId: string,
  set: Record<string, unknown>,
  opts: { path?: string[]; remove?: string[] } = {}
): Promise<{ error: string | null }> {
  const path = opts.path ?? []
  const remove = opts.remove ?? []
  if (path.length > 1) return { error: 'Settings path is deeper than one key' }
  // Brand has validated fields; it is only ever written at path ['brand'] by saveBrandSettings.
  if (path.length === 0 && ('brand' in set || remove.includes('brand'))) return { error: 'brand is saved through saveBrandSettings' }
  // Feature switches are only ever written per key at path ['features'] (owner-only save, lib/org-features.ts).
  if (path.length === 0 && ('features' in set || remove.includes('features'))) return { error: 'features are saved per key at path [features]' }
  // The industry profile is only ever written at path ['profile'] (lib/org-profile-server.ts applyIndustryProfile + the seed).
  if (path.length === 0 && ('profile' in set || remove.includes('profile'))) return { error: 'profile is saved at path [profile]' }
  // Sales tax has validated fields; it is only ever written at path ['salesTax'] by saveSalesTaxSettings.
  if (path.length === 0 && ('salesTax' in set || remove.includes('salesTax'))) return { error: 'salesTax is saved through saveSalesTaxSettings' }
  // Required after photos (lot stops / service visits) are only ever written at path ['afterPhotos'] (owners and admins, /api/admin/after-photos).
  if (path.length === 0 && ('afterPhotos' in set || remove.includes('afterPhotos'))) return { error: 'afterPhotos is saved at path [afterPhotos]' }
  // The time clock settings are only ever written at path ['timeTracking'] (owner-only, /api/admin/time/settings).
  if (path.length === 0 && ('timeTracking' in set || remove.includes('timeTracking'))) return { error: 'timeTracking is saved per key at path [timeTracking]' }
  // The hourly billing rules are only ever written at path ['hourlyBilling'] (owner-only, /api/admin/hourly-billing).
  if (path.length === 0 && ('hourlyBilling' in set || remove.includes('hourlyBilling'))) return { error: 'hourlyBilling is saved per key at path [hourlyBilling]' }
  // The company's default payment terms are only ever written at path ['paymentTerms'] (owners, /api/admin/payment-terms).
  if (path.length === 0 && ('paymentTerms' in set || remove.includes('paymentTerms'))) return { error: 'paymentTerms is saved at path [paymentTerms]' }
  // The quote price lock (band, typed lines) is only ever written at path ['quotePricing'] (owners, /api/admin/quote-pricing).
  if (path.length === 0 && ('quotePricing' in set || remove.includes('quotePricing'))) return { error: 'quotePricing is saved at path [quotePricing]' }
  // The quote margin panel, overhead, sod waste and trip rule are only ever written at path ['quoteMargin'] (owners, /api/admin/quote-margin).
  if (path.length === 0 && ('quoteMargin' in set || remove.includes('quoteMargin'))) return { error: 'quoteMargin is saved at path [quoteMargin]' }
  // The pay week has validated fields; it is only ever written at path ['payWeek'] by savePayWeekSchedule (super admins).
  if (path.length === 0 && ('payWeek' in set || remove.includes('payWeek'))) return { error: 'payWeek is saved through savePayWeekSchedule' }
  // The nightly auto-roll / end-of-day switches are only ever written at path ['scheduling'] (owners, /api/admin/scheduling-nightly).
  if (path.length === 0 && ('scheduling' in set || remove.includes('scheduling'))) return { error: 'scheduling is saved at path [scheduling]' }
  // Online payments has validated fields; it is only ever written at path ['onlinePayments'] (owners, lib/online-payments/accounts.ts).
  if (path.length === 0 && ('onlinePayments' in set || remove.includes('onlinePayments'))) return { error: 'onlinePayments is saved at path [onlinePayments]' }
  // AI connector settings (extra allowed app addresses) are only ever written at path ['aiConnector'] (owners, /api/admin/ai-connector).
  if (path.length === 0 && ('aiConnector' in set || remove.includes('aiConnector'))) return { error: 'aiConnector is saved at path [aiConnector]' }
  // The Gopher's on/off (owners, /api/admin/gopher) and its cron's day mark are only ever written at path ['gopher'].
  if (path.length === 0 && ('gopher' in set || remove.includes('gopher'))) return { error: 'gopher is saved at path [gopher]' }
  // Automatic customer messages are only ever written at path ['customerMessages'] (owners, /api/admin/customer-messages).
  if (path.length === 0 && ('customerMessages' in set || remove.includes('customerMessages'))) return { error: 'customerMessages is saved at path [customerMessages]' }
  // The provider export codes are only ever written at path ['payrollExport'] (owners, /api/admin/payroll/pay-week/export).
  if (path.length === 0 && ('payrollExport' in set || remove.includes('payrollExport'))) return { error: 'payrollExport is saved at path [payrollExport]' }
  // The pay sheet's colors, labels and math switch are only ever written at path ['paySheet'] (owners).
  if (path.length === 0 && ('paySheet' in set || remove.includes('paySheet'))) return { error: 'paySheet is saved at path [paySheet]' }
  // Who gets the "pay approved" email (people + typed addresses) is only ever written at path ['payrollAccounting'] (payroll admins, lib/payroll-accounting-email.ts).
  if (path.length === 0 && ('payrollAccounting' in set || remove.includes('payrollAccounting'))) return { error: 'payrollAccounting is saved at path [payrollAccounting]' }
  // "Send pay previews automatically" is only ever written at path ['payPreview'] (owners, lib/payroll-pay-preview-email.ts).
  if (path.length === 0 && ('payPreview' in set || remove.includes('payPreview'))) return { error: 'payPreview is saved at path [payPreview]' }
  // QuickBooks choices (account mapping, invoice mode, start date — later PRs) are only ever written at path ['quickbooks'] (owners).
  if (path.length === 0 && ('quickbooks' in set || remove.includes('quickbooks'))) return { error: 'quickbooks is saved at path [quickbooks]' }
  // The company's own words (agreement name) are only ever written per key at path ['terms'] (owners, /api/admin/settings type 'agreement_name').
  if (path.length === 0 && ('terms' in set || remove.includes('terms'))) return { error: 'terms is saved at path [terms]' }
  // Quote approval (deposit default, link life, terms) is only ever written at path ['quoteApproval'] (owners, /api/admin/quote-approval).
  if (path.length === 0 && ('quoteApproval' in set || remove.includes('quoteApproval'))) return { error: 'quoteApproval is saved at path [quoteApproval]' }
  // Insurance claim defaults (next steps per stage, reminder days) are only ever written at path ['insuranceClaims'] (owners, /api/admin/insurance-claims).
  if (path.length === 0 && ('insuranceClaims' in set || remove.includes('insuranceClaims'))) return { error: 'insuranceClaims is saved at path [insuranceClaims]' } // roofing-ok: insurance-gated
  // Measure yard materials settings (mulch depth, pine straw coverage) are only ever written at path ['areaMeasure'] (owners, /api/area-measure/settings).
  if (path.length === 0 && ('areaMeasure' in set || remove.includes('areaMeasure'))) return { error: 'areaMeasure is saved at path [areaMeasure]' }
  // The gutter price book item and downspout spacing are only ever written at path ['gutterMeasure'] (owners, /api/gutter-measure/settings). roofing-ok: a setting name, not screen text
  if (path.length === 0 && ('gutterMeasure' in set || remove.includes('gutterMeasure'))) return { error: 'gutterMeasure is saved at path [gutterMeasure]' }
  // Job checklist templates (one key per trade) are only ever written at path ['jobChecklists'] (owners and admins, /api/admin/job-checklists).
  if (path.length === 0 && ('jobChecklists' in set || remove.includes('jobChecklists'))) return { error: 'jobChecklists is saved per trade at path [jobChecklists]' }
  // The company look (staff colors) is only ever written at path ['look'] (owners, PATCH /api/admin/settings type 'look').
  if (path.length === 0 && ('look' in set || remove.includes('look'))) return { error: 'look is saved at path [look]' }
  // Color coding picks are only ever written at path ['colorCoding'] (admins and owners, PATCH /api/admin/settings type 'color_coding').
  if (path.length === 0 && ('colorCoding' in set || remove.includes('colorCoding'))) return { error: 'colorCoding is saved at path [colorCoding]' }
  // Signing choices (consent step, reminders, copies) are only ever written at path ['signing'] (owners, /api/admin/signing).
  if (path.length === 0 && ('signing' in set || remove.includes('signing'))) return { error: 'signing is saved at path [signing]' }
  // Crew incentive rules (lawn_landscape only) are only ever written at path ['crewIncentives'] (owners, /api/admin/crew-incentives).
  if (path.length === 0 && ('crewIncentives' in set || remove.includes('crewIncentives'))) return { error: 'crewIncentives is saved at path [crewIncentives]' }
  // Lead intake (routing mode, people, services, reminder hours) is only ever written at path ['leadIntake'] (/api/admin/lead-routing).
  if (path.length === 0 && ('leadIntake' in set || remove.includes('leadIntake'))) return { error: 'leadIntake is saved at path [leadIntake]' }
  // The request page's lead source is only ever written at path ['requestPage'] (admins / owners, lib/request-page-server.ts).
  if (path.length === 0 && ('requestPage' in set || remove.includes('requestPage'))) return { error: 'requestPage is saved at path [requestPage]' }
  // The work categories list (Residential / Commercial / …) is only ever written at path ['categories'] by lib/categories-db.ts (owners).
  if (path.length === 0 && ('categories' in set || remove.includes('categories'))) return { error: 'categories is saved at path [categories]' }
  // Proposal PDF wording (cover subtitle, process steps, why-us items) is only ever written at path ['proposalContent'] (owners, /api/admin/proposal-content).
  if (path.length === 0 && ('proposalContent' in set || remove.includes('proposalContent'))) return { error: 'proposalContent is saved at path [proposalContent]' }
  // The dashboard's card list is only ever written at path ['dashboardCards'] by saveDashboardCards (lib/dashboard-cards-server.ts, admins / owners).
  if (path.length === 0 && ('dashboardCards' in set || remove.includes('dashboardCards'))) return { error: 'dashboardCards is saved through saveDashboardCards' }
  // Service billing choices (auto draft invoice when a visit is done) are only ever written at path ['serviceBilling'] (owners, /api/admin/service-billing).
  if (path.length === 0 && ('serviceBilling' in set || remove.includes('serviceBilling'))) return { error: 'serviceBilling is saved at path [serviceBilling]' }
  // The Work board's "stuck after N days" and the default job owner are only ever written at paths ['workBoardTargets'] / ['defaultJobOwner'] (owners, lib/work-board-settings.ts).
  if (path.length === 0 && ('workBoardTargets' in set || remove.includes('workBoardTargets'))) return { error: 'workBoardTargets is saved at path [workBoardTargets]' }
  if (path.length === 0 && ('defaultJobOwner' in set || remove.includes('defaultJobOwner'))) return { error: 'defaultJobOwner is saved at path [defaultJobOwner]' }
  // The company's roof measure Load roof version (lidar v1 / v2) is only ever written at path ['roofMeasure'] (owners, /api/admin/roof-measure).
  if (path.length === 0 && ('roofMeasure' in set || remove.includes('roofMeasure'))) return { error: 'roofMeasure is saved at path [roofMeasure]' }
  // The nail box rates (admins, /api/admin/settings materials_coverage) and the add-on replaces keys `replaces:<item id>` (price book
  // editors, /api/admin/proposals via saveAddOnReplaces) are only ever written at path ['materialsOrder'].
  if (path.length === 0 && ('materialsOrder' in set || remove.includes('materialsOrder'))) return { error: 'materialsOrder is saved at path [materialsOrder]' }
  // Sisu (the store's auto-approve switch, the door repeat window, points for work) is only ever written at path ['sisu'].
  // `storeAutoApprove` decides whether prize requests skip the owner (review L4) and no route writes it yet; `points` and
  // `pointsSettledThrough` are written by lib/sisu-work-points-db.ts (owner / admin, and the hourly job).
  if (path.length === 0 && ('sisu' in set || remove.includes('sisu'))) return { error: 'sisu is saved at path [sisu]' }
  // The door soft wash setup (template, sub, work days, washes a day, standard price, terms) is only ever written at path ['softWash'] (owners, /api/admin/soft-wash).
  if (path.length === 0 && ('softWash' in set || remove.includes('softWash'))) return { error: 'softWash is saved at path [softWash]' }
  // Two-step sign-in (grace days, grace clock start) is only ever written at path ['twoStep'] (owners, /api/admin/two-step; the clock by lib/mfa-server.ts).
  if (path.length === 0 && ('twoStep' in set || remove.includes('twoStep'))) return { error: 'twoStep is saved at path [twoStep]' }
  if (Object.keys(set).length === 0 && remove.length === 0) return { error: null }

  const { error } = await client.rpc('merge_org_settings', { p_org_id: orgId, p_path: path, p_set: set, p_remove: remove })
  if (!error) return { error: null }
  if (!isMissingFunction(error)) return { error: error.message }

  const { data, error: readError } = await client.from('orgs').select('settings').eq('id', orgId).single()
  if (readError || !data) return { error: readError?.message ?? 'Organization not found' }
  const { error: writeError } = await client
    .from('orgs')
    .update({ settings: mergeSettingsAt((data as { settings?: unknown }).settings, path, set, remove) })
    .eq('id', orgId)
  return { error: writeError?.message ?? null }
}
