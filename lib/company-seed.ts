/**
 * New-company seed (multi-company plan slice 9) — run by scripts/seed-company.ts with the service-role key.
 *
 * Creates or updates ONE org: its `orgs` columns (name, phone, email, address, timezone), `settings.brand` (through
 * saveBrandSettings), the default permission presets (SQL `create_default_permission_presets`, only when the org has
 * none) plus the service role presets (Field Tech, Crew Lead, Office, Bookkeeper) for a profile with crews (`create_service_role_presets`), its trades (lib/org-trades-admin seed plan) and a first owner (role admin + `is_super_admin`).
 *
 * Safe to re-run: every step compares with what is stored and writes only the difference. It only ever touches the org
 * it targets: an existing org is changed only when the input names its id; a new org is refused when another org already
 * has that name; an owner email that belongs to another org stops the run before anything is written.
 * Dry run (the default) reads only and returns the same report with nothing written.
 */
import { NEW_COMPANY_SALES_TAX, SALES_TAX_SETTINGS_KEY } from '@/lib/sales-tax'
import { salesTaxColumnsReady } from '@/lib/sales-tax-server'
import { randomBytes } from 'crypto'

import type { SupabaseClient } from '@supabase/supabase-js'

import { brandPatchOps, saveBrandSettings, BRAND_SETTINGS_KEYS, type BrandPatch } from '@/lib/org-brand'
import { cleanTradeLabel, serviceIsTrade } from '@/lib/org-trades'
import { STARTER_TEMPLATES, starterTemplate } from '@/lib/service-plan-starters'
import { cleanTemplateInput, type TemplateInput } from '@/lib/service-plans'
import { orgDb } from '@/lib/supabase/org-db'
import { normalizeSubdomain } from '@/lib/company-host'
import { isMissingTable } from '@/lib/supabase/errors'
import { applyOrgTradesSeed, planOrgTradesSeed, readOrgTradesForSeed, type OrgTradeSeed } from '@/lib/org-trades-admin'
import { INDUSTRY_PROFILE_IDS, INDUSTRY_PROFILES, isIndustryProfileId, storedProfileId, type IndustryProfileId } from '@/lib/industry-profiles'
import { orgHasFieldCrews, SERVICE_PRESET_NAMES } from '@/lib/role-presets'
import { ORG_PROFILE_SETTINGS_KEY } from '@/lib/org-profile'
import { isOrgFeature, ORG_FEATURE_KEYS, ORG_FEATURES_SETTINGS_KEY, resolveOrgEntitlements, resolveOrgFeatures, type OrgFeature, type OrgFeatures } from '@/lib/org-features'
import { DEMO_FEATURES } from '@/lib/demo-company-data'
import { mergeOrgSettings } from '@/lib/org-settings'
import { applyDemoCompany } from '@/lib/demo-company-apply'
import { resetDemoOrg } from '@/lib/demo-reset'
import { ymdInZone } from '@/lib/service-plans'
import { DEFAULT_TIMEZONE } from '@/lib/timezone'

export interface CompanySeedInput {
  org: {
    id: string | null
    name: string
    phone: string
    email: string
    address: string
    timezone: string | null
    /** Company web address label (<subdomain>.<APP_BASE_DOMAIN>), normalized by lib/company-host normalizeSubdomain. null = leave as is. */
    subdomain: string | null
  }
  brand: BrandPatch
  /** null → the profile's trades (roofing / no profile = the standard list). */
  trades: OrgTradeSeed[] | null
  /** Industry profile (lib/industry-profiles.ts). null = leave as is (a new company with none = roofing defaults). */
  profile: IndustryProfileId | null
  /** Plan overrides (feature key → allowed), merged over the profile's defaults (`seedEntitlements`). null = no overrides. */
  entitlements: Partial<Record<OrgFeature, boolean>> | null
  owner: { email: string; fullName: string; phone: string | null }
  /** Plan templates to add (by name; an existing template of that name is kept as is). [] = none. */
  servicePlanTemplates: SeedTemplate[]
  /** The fictional demo company (scripts/seed-company.ts --demo): the org is created with `is_demo`, and its sample data is written. */
  demo: boolean
}

/** A plan template in a seed file: its own fields, or `starter` (lib/service-plan-starters.ts) + `tierPrices` + overrides. */
export type SeedTemplate = Omit<TemplateInput, 'trade'> & { trade: string }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/** Pure: validate the JSON input file. Every problem is listed at once. */
export function parseCompanySeedInput(raw: unknown): { ok: true; input: CompanySeedInput } | { ok: false; errors: string[] } {
  const errors: string[] = []
  const root = obj(raw)
  const org = obj(root.org)
  const owner = obj(root.owner)

  const id = str(org.id)
  if (id && !UUID_RE.test(id)) errors.push('org.id must be a uuid')
  const need = (label: string, v: unknown) => {
    const s = str(v)
    if (!s) errors.push(`${label} is required`)
    return s ?? ''
  }
  const name = need('org.name', org.name)
  const phone = need('org.phone', org.phone)
  const email = need('org.email', org.email)
  const address = need('org.address', org.address)
  if (email && !EMAIL_RE.test(email)) errors.push('org.email is not an email address')
  const timezone = str(org.timezone)
  if (timezone && !validTimeZone(timezone)) errors.push(`org.timezone "${timezone}" is not an IANA time zone`)
  // Same rule as sign-in routing and the orgs_subdomain_format check (lib/company-host.ts normalizeSubdomain).
  const rawSubdomain = org.subdomain
  let subdomain: string | null = null
  if (rawSubdomain !== undefined && rawSubdomain !== null) {
    subdomain = normalizeSubdomain(rawSubdomain)
    if (!subdomain) errors.push('org.subdomain must be one lowercase web-address label (a-z, 0-9, inner hyphens, up to 63) and not a reserved name')
  }

  const brandIn = obj(root.brand)
  const brand: BrandPatch = {}
  for (const key of Object.keys(brandIn)) {
    if (!(BRAND_SETTINGS_KEYS as readonly string[]).includes(key)) errors.push(`brand.${key} is not a brand field (${BRAND_SETTINGS_KEYS.join(', ')})`)
    else if (brandIn[key] !== null && typeof brandIn[key] !== 'string') errors.push(`brand.${key} must be text`)
    else brand[key as keyof BrandPatch] = brandIn[key]
  }

  // Plan templates: data in the seed file (a starter by key + prices, or a full template) — never code.
  const servicePlanTemplates: SeedTemplate[] = []
  if (root.servicePlanTemplates !== undefined && root.servicePlanTemplates !== null) {
    if (!Array.isArray(root.servicePlanTemplates)) errors.push('servicePlanTemplates must be a list')
    else
      root.servicePlanTemplates.forEach((raw, i) => {
        const entry = obj(raw)
        const starter = typeof entry.starter === 'string' ? starterTemplate(entry.starter) : null
        if (typeof entry.starter === 'string' && !starter) return errors.push(`servicePlanTemplates[${i}].starter "${entry.starter}" is not a starter (${STARTER_TEMPLATES.map((t) => t.key).join(', ')})`)
        const prices = obj(entry.tierPrices)
        const { starter: _s, tierPrices: _p, ...overrides } = entry
        const base = starter ? { ...starter, pricing: { ...starter.pricing, tiers: starter.pricing.tiers.map((t) => ({ ...t, price: prices[t.key] ?? t.price })) } } : {}
        const merged = { ...base, ...overrides } as Record<string, unknown>
        const trade = str(merged.trade)
        if (!trade) return errors.push(`servicePlanTemplates[${i}].trade is required (a trade label or slug)`)
        const clean = cleanTemplateInput({ ...merged, trade: 'x' })
        if (!clean.ok) return errors.push(`servicePlanTemplates[${i}]: ${clean.error}`)
        servicePlanTemplates.push({ ...(clean.value as TemplateInput), trade })
      })
  }

  let trades: OrgTradeSeed[] | null = null
  if (root.trades !== undefined && root.trades !== null) {
    if (!Array.isArray(root.trades) || root.trades.length === 0) {
      errors.push('trades must be a non-empty list (leave it out for the standard list)')
    } else {
      trades = []
      const seen = new Set<string>()
      root.trades.forEach((t, i) => {
        const row = obj(t)
        const label = cleanTradeLabel(row.label)
        if (!label) return errors.push(`trades[${i}].label is required (up to 40 characters)`)
        if (seen.has(label.toLowerCase())) return errors.push(`trades[${i}] "${label}" is listed twice`)
        seen.add(label.toLowerCase())
        let matchKeywords: string[] | null = null
        if (row.matchKeywords !== undefined && row.matchKeywords !== null) {
          if (!Array.isArray(row.matchKeywords) || row.matchKeywords.some((k) => typeof k !== 'string' || !k.trim())) {
            return errors.push(`trades[${i}].matchKeywords must be a list of text`)
          }
          for (const k of row.matchKeywords as string[]) {
            try {
              new RegExp(k, 'i')
            } catch {
              errors.push(`trades[${i}].matchKeywords "${k}" is not a valid pattern`)
            }
          }
          matchKeywords = (row.matchKeywords as string[]).map((k) => k.trim())
        }
        trades!.push({ label, matchKeywords })
      })
    }
  }

  let profile: IndustryProfileId | null = null
  if (root.profile !== undefined && root.profile !== null) {
    if (isIndustryProfileId(root.profile)) profile = root.profile
    else errors.push(`profile must be one of ${INDUSTRY_PROFILE_IDS.join(', ')}`)
  }

  let entitlements: Partial<Record<OrgFeature, boolean>> | null = null
  if (root.entitlements !== undefined && root.entitlements !== null) {
    const e = obj(root.entitlements)
    if (Array.isArray(root.entitlements) || typeof root.entitlements !== 'object') errors.push('entitlements must be an object of feature key → true/false')
    else {
      entitlements = {}
      for (const [k, v] of Object.entries(e)) {
        if (!isOrgFeature(k)) errors.push(`entitlements.${k} is not a feature (${ORG_FEATURE_KEYS.join(', ')})`)
        else if (typeof v !== 'boolean') errors.push(`entitlements.${k} must be true or false`)
        else entitlements[k] = v
      }
    }
  }

  const ownerEmail = need('owner.email', owner.email).toLowerCase()
  if (ownerEmail && !EMAIL_RE.test(ownerEmail)) errors.push('owner.email is not an email address')
  const fullName = need('owner.fullName', owner.fullName)

  if (errors.length) return { ok: false, errors }
  return {
    ok: true,
    input: {
      org: { id, name, phone, email, address, timezone, subdomain },
      brand,
      trades,
      profile,
      entitlements,
      owner: { email: ownerEmail, fullName, phone: str(owner.phone) },
      servicePlanTemplates,
      demo: root.demo === true,
    },
  }
}

/** The nil uuid stands for "the seed script" in plan_entitlement_log.staff_user_id (source = 'seed'); no user has it. */
export const SEED_ACTOR_ID = '00000000-0000-0000-0000-000000000000'

/**
 * Write a plan THROUGH set_plan_entitlement() (migration 202611270010) so every change has its plan_entitlement_log row
 * (actor = SEED_ACTOR_ID, source 'seed'). `have` = the plan now (null = NULL column = everything allowed); a key already at
 * its wanted value is skipped, except that a NULL plan writes every key so the stored map is explicit.
 */
async function writePlan(client: SupabaseClient, orgId: string, want: OrgFeatures, have: OrgFeatures | null): Promise<void> {
  const base = Object.fromEntries(ORG_FEATURE_KEYS.map((k) => [k, true]))
  for (const k of ORG_FEATURE_KEYS) {
    if (have && have[k] === want[k]) continue
    const { error } = await client.rpc('set_plan_entitlement', { p_org: orgId, p_staff: SEED_ACTOR_ID, p_feature: k, p_entitled: want[k], p_base: base, p_source: 'seed' })
    if (error) throw new Error(`plan ${k}: ${error.message}`)
  }
}

/**
 * What every NEW company gets on top of its industry profile, whatever its type (2026-12-26), so it can sell and connect its books
 * from day one. Never in the shared roofing profile: the original company runs on it.
 *  - `plan`: allowed. QuickBooks stays off until the owner turns it on and connects it.
 *  - `on`: also switched on. Quote approval is how a company without built-in contracts sells online.
 */
export const NEW_COMPANY_MODULES = { plan: ['quoteApproval', 'quickbooks'], on: ['quoteApproval'] } as const satisfies Record<string, readonly OrgFeature[]>

/** The plan a company row is created with: every module answered "no", so a part with a "missing = included" rule is off too. */
const NOTHING_IN_PLAN = Object.fromEntries(ORG_FEATURE_KEYS.map((k) => [k, false])) as OrgFeatures

/** Pure: the switches a new company needs saved (its plan allows them and its profile does not already turn them on). */
export function newCompanySwitches(profile: IndustryProfileId | null, plan: OrgFeatures): Partial<OrgFeatures> {
  const byProfile = resolveOrgFeatures(profile ? { features: {}, profile: { id: profile } } : {})
  return Object.fromEntries(NEW_COMPANY_MODULES.on.filter((k) => plan[k] && !byProfile[k]).map((k) => [k, true]))
}

/**
 * Pure: the plan a seeded company gets. Default = everything its industry profile turns on (roofing / no profile = the
 * original features); a demo company also gets every module its sample data uses (DEMO_FEATURES); the seed file's
 * `entitlements` then override key by key. `newCompany` adds NEW_COMPANY_MODULES; an existing company never gets them here. Every key is written (a left-out key would mean "not in plan").
 */
export function seedEntitlements(input: Pick<CompanySeedInput, 'profile' | 'demo' | 'entitlements'>, opts: { newCompany?: boolean } = {}): OrgFeatures {
  const base = resolveOrgFeatures(input.profile ? { features: {}, profile: { id: input.profile } } : {})
  const out = { ...base }
  if (opts.newCompany) for (const k of NEW_COMPANY_MODULES.plan) out[k] = true
  if (input.demo) for (const k of ORG_FEATURE_KEYS) if (DEMO_FEATURES[k] === true) out[k] = true
  for (const k of ORG_FEATURE_KEYS) {
    const o = input.entitlements?.[k]
    if (typeof o === 'boolean') out[k] = o
  }
  return out
}

export interface CompanySeedOptions {
  apply: boolean
  /** The deployment's DEPLOYMENT_ORG_ID, when set: the run refuses any other org. */
  deploymentOrgId?: string | null
  /** First password for a NEW owner login (else a random one is generated and reported once). Never stored in the input. */
  ownerPassword?: string | null
  /** Allow changing an org that already has jobs, deals or customers (a live company). */
  allowExisting?: boolean
  /** Allow making this owner a super admin when the org already has another one. */
  addOwner?: boolean
  /** Demo only: wipe the demo org (it must carry the demo flag) and rebuild it. Refused for any other company. */
  reset?: boolean
  /** Clock for the demo data (tests); default now. */
  now?: Date
}

export interface CompanySeedReport {
  applied: boolean
  orgId: string | null
  lines: string[]
  /** Set only when a new owner login was created with a generated password (apply only). */
  generatedOwnerPassword?: string
  /** Demo apply only: every login made (printed once by the script, never stored) and what could not be written. */
  demo?: { logins: Array<{ role: string; email: string; password: string }>; portalLink: string | null; portalPath: string | null; skipped: string[] }
}

type OrgRow = { plan_entitlements?: unknown; is_demo?: boolean | null; id: string; name: string | null; phone: string | null; email: string | null; address: string | null; timezone?: string | null; subdomain?: string | null; brand?: unknown; profile?: unknown; features?: unknown }
type UserRow = { id: string; org_id: string | null; email: string | null; role: string | null; is_super_admin: boolean | null; active: boolean | null; full_name: string | null }

class SeedStop extends Error {}

async function must<T>(p: PromiseLike<{ data: T; error: { message?: string; code?: string } | null }>, what: string): Promise<T> {
  const { data, error } = await p
  if (error) throw new Error(`${what}: ${error.message ?? error.code ?? 'failed'}`)
  return data
}

async function findAuthUserId(client: SupabaseClient, email: string): Promise<string | null> {
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await client.auth.admin.listUsers({ page, perPage: 1000 })
    if (error) throw new Error(`auth users: ${error.message}`)
    const hit = data.users.find((u) => (u.email ?? '').toLowerCase() === email)
    if (hit) return hit.id
    if (data.users.length < 1000) return null
  }
  throw new Error('auth users: more than 50,000 logins — look the owner up by hand')
}

/** Run the seed. Dry run unless `apply`. Throws on a refusal or a failed write (writes already made stay; re-run to finish). */
export async function runCompanySeed(client: SupabaseClient, input: CompanySeedInput, opts: CompanySeedOptions): Promise<CompanySeedReport> {
  const lines: string[] = []
  const say = (s: string) => lines.push(`${opts.apply ? '' : '[dry run] '}${s}`)
  const report: CompanySeedReport = { applied: opts.apply, orgId: input.org.id, lines }
  if (opts.reset && !input.demo) throw new SeedStop('--reset only exists for the demo company (--demo). Nothing was written.')

  // ---- read phase: every refusal happens here, before anything is written ----
  let org: OrgRow | null = null
  if (input.org.id) {
    org = await must(
      client
        .from('orgs')
        .select(`id, name, phone, email, address, timezone, plan_entitlements, ${input.demo ? 'is_demo, ' : ''}${input.org.subdomain ? 'subdomain, ' : ''}brand:settings->brand, profile:settings->profile, features:settings->features`)
        .eq('id', input.org.id)
        .maybeSingle(),
      'read org'
    )
    if (!org) throw new SeedStop(`No org with id ${input.org.id}. Leave org.id out to create a new company.`)
  } else {
    const same = await must(client.from('orgs').select(input.demo ? 'id, is_demo' : 'id').ilike('name', input.org.name.replace(/[%_\\]/g, '\\$&')), 'read orgs')
    const sameRows = (same ?? []) as unknown as Array<{ id: string; is_demo?: boolean | null }>
    // A demo run re-finds ITS OWN demo company by name (so a re-run / --reset needs no org id); anything else is refused below.
    if (input.demo && sameRows.length === 1 && sameRows[0].is_demo === true) {
      org = await must(
        client.from('orgs').select(`id, name, phone, email, address, timezone, plan_entitlements, is_demo, ${input.org.subdomain ? 'subdomain, ' : ''}brand:settings->brand, profile:settings->profile, features:settings->features`).eq('id', sameRows[0].id).maybeSingle(),
        'read demo org'
      )
    } else if (sameRows.length) {
      throw new SeedStop(
        `An org named "${input.org.name}" already exists (${sameRows.map((o) => o.id).join(', ')}). ` +
          'If it is this company, put its id in org.id and re-run; nothing was written.'
      )
    }
  }
  if (input.demo && org && org.is_demo !== true) {
    // The demo flag is the database's, set only when the org is created by this script — never taken from the input.
    throw new SeedStop(`Org ${org.id} is not a demo company (no demo flag). The demo seed only ever touches a demo company; nothing was written.`)
  }
  if (input.org.subdomain) {
    // Needs migration 202611100070 (orgs.subdomain); before it the read fails here, before anything is written.
    const taken = await must(client.from('orgs').select('id').eq('subdomain', input.org.subdomain), 'read company addresses (is migration 202611100070 applied?)')
    const others = ((taken ?? []) as { id: string }[]).filter((o) => o.id !== org?.id)
    if (others.length) {
      throw new SeedStop(`The web address "${input.org.subdomain}" already belongs to org ${others.map((o) => o.id).join(', ')}; nothing was written.`)
    }
    // A former address of another company stays theirs (its old links redirect there; migration 202611100095).
    // org-scope-ok: deliberately across companies — is this name any OTHER company's former address?
    const aliases = await client.from('org_subdomain_aliases').select('org_id').eq('subdomain', input.org.subdomain)
    if (aliases.error && !isMissingTable(aliases.error)) throw new Error(`read former company addresses: ${aliases.error.message ?? aliases.error.code}`)
    const formerOf = ((aliases.data ?? []) as { org_id: string }[]).filter((a) => a.org_id !== org?.id)
    if (formerOf.length) {
      throw new SeedStop(`The web address "${input.org.subdomain}" is a former address of org ${formerOf.map((a) => a.org_id).join(', ')}; nothing was written.`)
    }
  }
  const deploymentOrgId = opts.deploymentOrgId?.trim() || null
  if (deploymentOrgId && org && org.id !== deploymentOrgId) {
    throw new SeedStop(`This env's DEPLOYMENT_ORG_ID is ${deploymentOrgId}, not ${org.id}; refusing to touch another company's org.`)
  }
  if (deploymentOrgId && !org) {
    throw new SeedStop(`This env's DEPLOYMENT_ORG_ID is ${deploymentOrgId}; a new org can only be created from an env without it.`)
  }

  if (org) {
    const counts: Record<string, number> = {}
    for (const table of ['production_jobs', 'opportunities', 'customers']) {
      const { count, error } = await client.from(table).select('id', { count: 'exact', head: true }).eq('org_id', org.id)
      if (error) throw new Error(`count ${table}: ${error.message ?? 'failed'}`)
      counts[table] = count ?? 0
    }
    const live = Object.values(counts).some((n) => n > 0)
    const summary = Object.entries(counts).map(([t, n]) => `${n} ${t}`).join(', ')
    if (live && input.demo && !opts.reset) {
      throw new SeedStop(`The demo company ${org.id} is already built (${summary}). Re-run with --reset to wipe it and rebuild; nothing was written.`)
    }
    if (live && !opts.allowExisting && !input.demo) {
      throw new SeedStop(`Org ${org.id} is in use (${summary}). Re-run with --allow-existing only if you mean to change it; nothing was written.`)
    }
    if (live && !input.demo) say(`org ${org.id} is in use (${summary}) — continuing (--allow-existing)`)
  }

  if (input.demo && opts.reset && org) {
    if (!opts.apply) {
      say(`reset: would wipe the demo company ${org.id} (every table row it owns, and its logins) and rebuild it`)
    } else {
      const wiped = await resetDemoOrg(client, org.id)
      const again = await runCompanySeed(client, { ...input, org: { ...input.org, id: org.id } }, { ...opts, reset: false })
      again.lines.unshift(`reset: wiped ${wiped.rows} rows in ${wiped.tables} tables and ${wiped.logins} logins; rebuilding`)
      return again
    }
  }

  const ownerRows = await must(
    // org-scope-ok: cross-company on purpose — finds the owner's email in ANY company so the seed refuses one that belongs to another org
    client.from('users').select('id, org_id, email, role, is_super_admin, active, full_name').ilike('email', input.owner.email.replace(/[%_\\]/g, '\\$&')),
    'read owner'
  )
  const ownerRow = ((ownerRows ?? []) as UserRow[])[0] ?? null
  if (ownerRow && ownerRow.org_id !== (org?.id ?? null)) {
    throw new SeedStop(`${input.owner.email} already belongs to another org (${ownerRow.org_id}); nothing was written.`)
  }

  if (org) {
    const supers = (await must(
      client.from('users').select('id, email').eq('org_id', org.id).eq('is_super_admin', true),
      'read super admins'
    )) as { id: string; email: string | null }[]
    const others = (supers ?? []).filter((u) => u.id !== ownerRow?.id)
    const becomesSuper = !ownerRow || ownerRow.is_super_admin !== true
    if (becomesSuper && others.length && !opts.addOwner) {
      throw new SeedStop(
        `Org ${org.id} already has a super admin (${others.map((u) => u.email ?? u.id).join(', ')}); ` +
          `re-run with --add-owner to make ${input.owner.email} another one. Nothing was written.`
      )
    }
  }

  // ---- org row ----
  const columns = { name: input.org.name, phone: input.org.phone, email: input.org.email, address: input.org.address }
  const wantColumns: Record<string, string> = {
    ...columns,
    ...(input.org.timezone ? { timezone: input.org.timezone } : {}),
    ...(input.org.subdomain ? { subdomain: input.org.subdomain } : {}),
  }
  let orgId: string
  if (!org) {
    const taxReady = await salesTaxColumnsReady(client)
    say(
      `create ${input.demo ? 'DEMO ' : ''}org "${input.org.name}" ` +
        (taxReady
          ? '(sales tax: on, no rates until the owner adds them)'
          : '(sales tax: NOT set up — apply migration 202611110040, then the owner saves Settings → Sales tax)')
    )
    if (!opts.apply) {
      orgId = '(new org)'
    } else {
      // Sales tax starts SET UP with no rates (lib/sales-tax.ts) — only once migration 202611110040 is applied (the
      // same check as the owner save); before that the company is left not set up and the owner saves Settings ->
      // Sales tax after the migration.
      const settings = taxReady ? { [SALES_TAX_SETTINGS_KEY]: { ...NEW_COMPANY_SALES_TAX } } : {}
      const created = await must(client.from('orgs').insert({ ...wantColumns, settings, plan_entitlements: NOTHING_IN_PLAN, ...(input.demo ? { is_demo: true } : {}) }).select('id').single(), 'create org')
      orgId = (created as { id: string }).id
      say(`org id ${orgId} — put it in org.id for every re-run`)
    }
  } else {
    orgId = org.id
    const diff: Record<string, string> = {}
    for (const [k, v] of Object.entries(wantColumns)) if ((org as Record<string, unknown>)[k] !== v) diff[k] = v
    if (Object.keys(diff).length) {
      say(`update org ${orgId}: ${Object.keys(diff).join(', ')}`)
      if (opts.apply) await must(client.from('orgs').update(diff).eq('id', orgId), 'update org')
    } else say(`org ${orgId}: columns already match`)
  }
  report.orgId = opts.apply || org ? orgId : null

  // ---- settings.brand (the one writer) ----
  const storedBrand = obj(org?.brand)
  const { set, remove } = brandPatchOps(input.brand)
  const brandDiff: BrandPatch = {}
  for (const [k, v] of Object.entries(set)) if (storedBrand[k] !== v) brandDiff[k as keyof BrandPatch] = v
  for (const k of remove) if (k in storedBrand) brandDiff[k] = ''
  if (Object.keys(brandDiff).length) {
    say(`brand: ${Object.keys(brandDiff).map((k) => (brandDiff[k as keyof BrandPatch] === '' ? `clear ${k}` : `set ${k}`)).join(', ')}`)
    if (opts.apply) {
      const { error } = await saveBrandSettings(client, orgId, brandDiff)
      if (error) throw new Error(`brand: ${error}`)
    }
  } else say('brand: already matches')
  if (!set.shortName && !str(storedBrand.shortName)) say('note: no brand.shortName — documents use the company name as the short name')

  // ---- industry profile (settings.profile; the profile itself only sets defaults) ----
  if (input.profile) {
    const want = { id: input.profile, version: INDUSTRY_PROFILES[input.profile].version }
    const stored = obj(org?.profile)
    if (stored.id === want.id && stored.version === want.version) say(`profile: already ${INDUSTRY_PROFILES[input.profile].label}`)
    else {
      say(`profile: set ${INDUSTRY_PROFILES[input.profile].label} (v${want.version})`)
      if (opts.apply) {
        const { error } = await mergeOrgSettings(client, orgId, want, { path: [ORG_PROFILE_SETTINGS_KEY] })
        if (error) throw new Error(`profile: ${error}`)
      }
    }
  }

  // ---- plan (orgs.plan_entitlements, server-only; lib/org-features.ts) ----
  // A NEW company gets its profile's modules (+ the seed file's overrides). An existing company is only changed when the
  // seed file names `entitlements` (or it is the demo company); otherwise its plan (NULL = everything allowed) is left alone.
  const wantPlan = seedEntitlements(input, { newCompany: !org })
  if (!org) {
    const switches = newCompanySwitches(input.profile, wantPlan)
    if (Object.keys(switches).length) {
      say(`features: turn on ${Object.keys(switches).join(', ')}`)
      if (opts.apply) {
        const { error } = await mergeOrgSettings(client, orgId, switches, { path: [ORG_FEATURES_SETTINGS_KEY] })
        if (error) throw new Error(`features: ${error}`)
      }
    }
    // The company row was created with every module written as "not in plan", so a seed that stops half way can never leave it
    // with everything allowed; the real plan is written below through set_plan_entitlement(), one log row per module.
    if (opts.apply) await writePlan(client, orgId, wantPlan, null)
    say(`plan: entitled to ${ORG_FEATURE_KEYS.filter((k) => wantPlan[k]).length} of ${ORG_FEATURE_KEYS.length} modules (${INDUSTRY_PROFILES[input.profile ?? 'roofing'].label} profile${input.entitlements ? ' + overrides' : ''})`)
  } else if (input.entitlements || input.demo) {
    const have = org.plan_entitlements == null ? null : resolveOrgEntitlements(org.plan_entitlements)
    if (have && ORG_FEATURE_KEYS.every((k) => have[k] === wantPlan[k])) say('plan: already matches')
    else {
      say(`plan: set ${ORG_FEATURE_KEYS.filter((k) => wantPlan[k]).length} of ${ORG_FEATURE_KEYS.length} modules`)
      if (opts.apply) await writePlan(client, orgId, wantPlan, have)
    }
  }

  // ---- first owner ----
  let ownerId: string | null = ownerRow?.id ?? null
  if (ownerRow) {
    const diff: Record<string, unknown> = {}
    if (ownerRow.role !== 'admin') diff.role = 'admin'
    if (ownerRow.is_super_admin !== true) diff.is_super_admin = true
    if (ownerRow.active === false) diff.active = true
    if (Object.keys(diff).length) {
      say(`owner ${input.owner.email}: set ${Object.keys(diff).join(', ')}`)
      if (opts.apply) await must(client.from('users').update(diff).eq('id', ownerRow.id).eq('org_id', orgId), 'update owner')
    } else say(`owner ${input.owner.email}: already the super admin`)
  } else {
    const authId = await findAuthUserId(client, input.owner.email)
    say(`owner ${input.owner.email}: ${authId ? 'attach existing login' : 'create login'} + profile (admin, super admin)`)
    if (opts.apply) {
      ownerId = authId
      if (!ownerId) {
        const password = opts.ownerPassword?.trim() || randomBytes(12).toString('base64url')
        const created = await client.auth.admin.createUser({
          email: input.owner.email,
          password,
          email_confirm: true,
          user_metadata: { full_name: input.owner.fullName },
        })
        if (created.error || !created.data.user) throw new Error(`create owner login: ${created.error?.message ?? 'failed'}`)
        ownerId = created.data.user.id
        if (!opts.ownerPassword?.trim()) report.generatedOwnerPassword = password
      }
      await must(
        client.from('users').insert({
          id: ownerId,
          email: input.owner.email,
          full_name: input.owner.fullName,
          phone: input.owner.phone,
          role: 'admin',
          is_super_admin: true,
          org_id: orgId,
          active: true,
          canvass_pin_visibility: 'org',
          dashboard_view: 'sales',
        }),
        'create owner profile'
      )
    }
  }

  // ---- permission presets (the SQL function, only for an org that has none) ----
  const presetCount = org
    ? ((await must(client.from('permission_presets').select('id').eq('org_id', orgId).limit(1), 'read presets')) as unknown[]).length
    : 0
  if (presetCount === 0) {
    say('roles: create the default permission presets')
    if (opts.apply) {
      const { error } = await client.rpc('create_default_permission_presets', { p_org_id: orgId, p_created_by: ownerId })
      if (error) throw new Error(`roles: create_default_permission_presets: ${error.message}`)
    }
  } else say('roles: presets already exist')

  // The system "Field Tech" preset (crew members) for a company whose profile has crews (service plans / time clock); one per
  // company, idempotent (SQL create_service_role_presets, migration 202611300020). A roofing company without those switches gets none.
  const wantPlanForPresets = wantPlan
  const profileForPresets = input.profile ?? storedProfileId({ profile: org?.profile })
  // Same answer as the Add User screen: profile defaults + the company's saved switches + its plan (lib/role-presets.ts).
  const planForPresets = !org || input.entitlements || input.demo ? wantPlanForPresets : org.plan_entitlements
  if (orgHasFieldCrews({ features: org?.features ?? {}, profile: { id: profileForPresets } }, planForPresets)) {
    const haveNames = org ? new Set(((await must(client.from('permission_presets').select('name').eq('org_id', orgId), 'read service role presets')) as Array<{ name: string }>).map((r) => r.name)) : new Set<string>()
    const haveFieldTech = SERVICE_PRESET_NAMES.every((n) => haveNames.has(n))
    if (haveFieldTech) say('roles: service role presets already exist')
    else {
      say('roles: create the service role presets (Field Tech, Crew Lead, Office, Bookkeeper)')
      if (opts.apply) {
        const { error } = await client.rpc('create_service_role_presets', { p_org_id: orgId, p_created_by: ownerId })
        if (error) throw new Error(`roles: create_service_role_presets: ${error.message}`)
      }
    }
  }

  // ---- trades (the org_trades writer) ----
  const canRead = opts.apply || org
  const existing = canRead ? await readOrgTradesForSeed(client, orgId) : null
  if (canRead && existing === null) {
    say('trades: WARNING org_trades table missing (migration 202611060030) — the app uses the standard list until it is applied; re-run after')
  } else {
    // a brand-new org (dry run) starts with what the orgs insert trigger seeds: the standard list
    const current = existing ?? planOrgTradesSeed([], null).insert.map((t) => ({ slug: t.slug, label: t.label, sort: t.sort, active: true, matchKeywords: t.match_keywords }))
    // Trades in the input win; else the profile's starting trades (roofing / no profile → the standard list).
    const plan = planOrgTradesSeed(current, input.trades ?? (input.profile ? INDUSTRY_PROFILES[input.profile].trades : null))
    const parts = [
      ...plan.insert.map((t) => `add ${t.label} (${t.slug})`),
      ...plan.update.map((u) => `update ${u.slug} (${Object.keys(u.set).join(', ')})`),
      ...plan.deactivate.map((s) => `turn off ${s}`),
    ]
    say(parts.length ? `trades: ${parts.join('; ')}` : 'trades: already match')
    if (opts.apply && parts.length) await applyOrgTradesSeed(client, orgId, ownerId, plan)
  }

  // ---- plan templates (by name; existing ones are never changed — owners edit them in Settings) ----
  if (input.servicePlanTemplates.length) {
    const db = orgDb(client, orgId)
    const have = canRead
      ? await db.from('service_plan_templates').select('name').then((r: { data: Array<{ name: string }> | null; error: { message?: string } | null }) => (r.error ? null : new Set((r.data ?? []).map((x) => x.name.toLowerCase()))))
      : new Set<string>()
    if (have === null) say('plan templates: WARNING table missing (migration 202611110030) — re-run after it is applied')
    else {
      const trades = (canRead ? await readOrgTradesForSeed(client, orgId) : null) ?? []
      for (const t of input.servicePlanTemplates) {
        if (have.has(t.name.toLowerCase())) {
          say(`plan templates: "${t.name}" already exists (kept)`)
          continue
        }
        const trade = trades.find((x) => serviceIsTrade(t.trade, x))
        if (!trade && opts.apply) throw new Error(`plan templates: "${t.name}" — no trade "${t.trade}" in this company`)
        say(`plan templates: add "${t.name}" (${trade?.label ?? t.trade})`)
        if (opts.apply && trade) {
          const { error } = await db.from('service_plan_templates').insert({ ...t, trade: trade.slug, created_by: ownerId, updated_by: ownerId })
          if (error) throw new Error(`plan templates: ${error.message}`)
        }
      }
    }
  }

  // ---- the demo company's sample data (its own flag is re-checked inside: only a demo org is ever written) ----
  if (input.demo) {
    if (!opts.apply || !ownerId) {
      say('demo data: would add ~40 customers (3 commercial accounts), plan templates, 6 weeks of visits each way, crews + time, quotes, invoices, purchase orders, threads, a portal customer')
    } else {
      const now = opts.now ?? new Date()
      const demo = await applyDemoCompany(client, orgId, ownerId, { now, today: ymdInZone(now, DEFAULT_TIMEZONE), timeZone: DEFAULT_TIMEZONE })
      for (const l of demo.lines) say(`demo ${l}`)
      for (const l of demo.skipped) say(`demo SKIPPED ${l}`)
      const logins = [...demo.logins]
      if (report.generatedOwnerPassword) logins.unshift({ role: 'owner', email: input.owner.email, password: report.generatedOwnerPassword })
      report.demo = { logins, portalLink: demo.portalLink, portalPath: demo.portalPath, skipped: demo.skipped }
    }
  }

  return report
}

export { SeedStop }
