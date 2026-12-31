/**
 * What HQ may know about a company: account facts only. THE ONLY HQ file that reads a company's own tables (test-locked, columns
 * and all, in lib/__tests__/hq-isolation.test.ts): name, address, plan, which parts are on, how many people, when somebody last used it,
 * and whether support access is on. Never a customer, job, amount, message, file, or anybody's name, email or phone.
 * Anything more is seen only through support access, which the company turns on itself (lib/support/).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { companyAppUrl } from '@/lib/company-host'
import { ORG_FEATURE_DEFS, type OrgFeature } from '@/lib/org-features'
import { LATELY_DAYS } from '@/lib/hq/rules'
import { currentPlan, DOOR_TO_DOOR_FEATURES, ESSENTIALS_FEATURES, GROWTH_FEATURES, OUTSIDE_PLANS, partsOn, planLabel } from '@/lib/plan-presets'
import { readSupportAccess } from '@/lib/support/access'
import { listPlanCompanies } from '@/lib/support/plans'

export type CompanyFacts = {
  orgId: string
  name: string
  /** The web address people type, without https. null = none yet. */
  address: string | null
  url: string | null
  plan: string
  /** Parts outside the plans that are on (texting, The Gopher…). */
  addOns: string[]
  partsOn: string[]
  people: number
  /** People who used it in the last 7 days. */
  peopleLately: number
  lastUsedAt: string | null
}

const PAGE = 1000

type Usage = Pick<CompanyFacts, 'people' | 'peopleLately' | 'lastUsedAt'>

async function usageByCompany(admin: SupabaseClient, now: Date): Promise<Map<string, Usage>> {
  const since = now.getTime() - LATELY_DAYS * 86_400_000
  const out = new Map<string, Usage>()
  for (let from = 0; ; from += PAGE) {
    // org-scope-ok: every company on purpose, to count; reads no name, email, phone or role
    const { data, error } = await admin.from('users').select('org_id, active, last_seen_at').order('id').range(from, from + PAGE - 1)
    if (error) throw new Error(`hq usage: ${error.message}`)
    const rows = (data as Array<{ org_id: string | null; active: boolean | null; last_seen_at: string | null }> | null) ?? []
    for (const r of rows) {
      if (!r.org_id || r.active === false) continue
      const u = out.get(r.org_id) ?? { people: 0, peopleLately: 0, lastUsedAt: null }
      const seen = r.last_seen_at ? Date.parse(r.last_seen_at) : NaN
      u.people += 1
      if (seen >= since) u.peopleLately += 1
      if (r.last_seen_at && !(u.lastUsedAt && Date.parse(u.lastUsedAt) >= seen)) u.lastUsedAt = r.last_seen_at
      out.set(r.org_id, u)
    }
    if (rows.length < PAGE) return out
  }
}

/** Every real company (the made-up demo company is left out), by name. Throws when it cannot be read: a gap is never shown as "nobody". */
export async function listCompanyFacts(admin: SupabaseClient, now: Date = new Date()): Promise<CompanyFacts[]> {
  const [plans, orgs, usage] = await Promise.all([
    listPlanCompanies(admin),
    // org-scope-ok: every company on purpose, HQ's own list
    admin.from('orgs').select('id, subdomain, is_demo'),
    usageByCompany(admin, now),
  ])
  if (orgs.error) throw new Error(`hq companies: ${orgs.error.message}`)
  const rows = new Map(((orgs.data as Array<{ id: string; subdomain: string | null; is_demo: boolean | null }> | null) ?? []).map((o) => [o.id, o]))
  return plans.flatMap((p) => {
    const row = rows.get(p.orgId)
    if (!row || row.is_demo) return []
    const on = partsOn({ profile: p.profileId, features: p.switches }, p.entitlements)
    const label = (k: OrgFeature) => ORG_FEATURE_DEFS[k].label
    const plan = p.unrestricted ? null : currentPlan(p.entitlements, p.profileId)
    const url = companyAppUrl(row.subdomain)
    return [{
      orgId: p.orgId,
      name: p.name,
      address: url ? url.replace('https://', '') : null,
      url,
      plan: p.unrestricted ? 'Everything (no plan set)' : plan ? planLabel(plan) : 'Own mix',
      addOns: OUTSIDE_PLANS.filter((k) => on[k]).map(label),
      partsOn: [...ESSENTIALS_FEATURES, ...GROWTH_FEATURES, ...DOOR_TO_DOOR_FEATURES].filter((k) => on[k]).map(label),
      ...(usage.get(p.orgId) ?? { people: 0, peopleLately: 0, lastUsedAt: null }),
    }]
  })
}

export type SupportFacts = {
  /** Is the company's own switch on right now. null = could not be read: never shown as off. */
  on: boolean | null
  /** Until when (null = always). */
  until: string | null
  /** Our visits, newest first. null = could not be read: never shown as none. */
  visits: string[] | null
  /** The existing support screen (it lives on the operator's own company address). null = its address is not known right now. */
  door: string | null
}

export async function supportFacts(admin: SupabaseClient, orgId: string): Promise<SupportFacts> {
  const [live, log, operator] = await Promise.all([
    readSupportAccess(admin, orgId),
    admin.from('support_access_log').select('at').eq('org_id', orgId).eq('event', 'enter').order('id', { ascending: false }).limit(5),
    // org-scope-ok: the operator's own company, only for the address of the support screen
    admin.from('orgs').select('subdomain').eq('support_access_always', true).limit(1),
  ])
  const home = companyAppUrl((operator.data as Array<{ subdomain: string | null }> | null)?.[0]?.subdomain)
  return {
    on: live === 'unreadable' ? null : live !== null,
    until: live !== 'unreadable' && live?.kind === 'grant' ? live.expiresAt : null,
    visits: log.error ? null : ((log.data as Array<{ at: string }> | null) ?? []).map((v) => v.at),
    door: home ? `${home}/support` : null,
  }
}
