/**
 * Recurring lines in the quote builder (server only): what the builder may save, and which plan templates it may offer.
 * A recurring line is a `proposal_line_items` row tied to a service plan template (`service_plan_template_id`); it carries
 * NO one-time amount (`line_total` 0), its `unit_price` is the plan price (a salesperson may override the template's), and
 * seasons / frequency / billing basis always come from the template. Only offered when BOTH `servicePlans` and
 * `quoteApproval` are on, so a company without plans on quotes (every roofing company) never sees or stores one.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { roundMoney } from '@/lib/money'
import { loadOrgFeatures } from '@/lib/org-features'
import { packageTileOf, type PackageTileData } from '@/lib/quotes/package-quote'
import { billsTax } from '@/lib/sales-tax'
import { loadOrgSalesTax } from '@/lib/sales-tax-server'
import { isPackageTemplate, isRecurringLine, templateOfferedOnQuote } from '@/lib/quotes/recurring'
import { packageStartDefault } from '@/lib/service-packages'
import { BILLING_BASIS_LABELS, addDaysYmd, isYmd, ymdInZone, planScheduleText, type BillingBasis } from '@/lib/service-plans'
import { loadTemplate, loadTemplates } from '@/lib/service-plans-db'

export type BuilderPlanTemplate = { id: string; name: string; description: string; billing_basis: BillingBasis; basisLabel: string; schedule: string; defaultPrice: number | null; taxable: boolean; /** A membership package: its card. Null = an ordinary plan. */ package: PackageTileData | null }

/** Both company switches on? */
export async function recurringQuoteLinesOn(admin: SupabaseClient, orgId: string): Promise<boolean> {
  const f = await loadOrgFeatures(admin, orgId)
  return f.servicePlans && f.quoteApproval
}

/** The templates the builder offers (active, not hourly, takes a typed price). Empty when the switches are off. */
export async function builderPlanTemplates(admin: SupabaseClient, orgId: string): Promise<BuilderPlanTemplate[]> {
  if (!(await recurringQuoteLinesOn(admin, orgId))) return []
  const [{ templates }, salesTax] = await Promise.all([loadTemplates(admin, orgId, { activeOnly: true }), loadOrgSalesTax(admin, orgId)])
  return templates
    .filter((t) => templateOfferedOnQuote({ active: t.active, billing_basis: t.billing_basis, allowCustom: t.pricing.allowCustom }))
    .map((t) => ({
      id: t.id,
      name: t.name,
      // Only a package's description goes on the quote (its customer-facing card text); an ordinary template's may be office notes.
      description: isPackageTemplate(t) ? (t.description ?? '').trim() : '',
      billing_basis: t.billing_basis,
      basisLabel: BILLING_BASIS_LABELS[t.billing_basis],
      schedule: planScheduleText(t.seasons, t.included_services),
      defaultPrice: t.pricing.tiers[0]?.price ?? null,
      taxable: billsTax(salesTax, t.taxable),
      package: isPackageTemplate(t) ? packageTileOf(t, salesTax) : null,
    }))
}

/**
 * The start date a new recurring line gets before the rep changes it, from today in the COMPANY's time zone: a plan a week out,
 * a membership package the 1st of the first month at least 7 days out (`packageStartDefault`). Null when it cannot be worked out.
 */
export async function planStartDefault(admin: SupabaseClient, orgId: string, kind: 'plan' | 'package' = 'plan'): Promise<string | null> {
  const d = await planStartDefaults(admin, orgId)
  return kind === 'package' ? d.packageStartDefault : d.planStartDefault
}

/** Both start defaults from ONE time-zone read (the builder needs both). Nulls when the zone cannot be read. */
export async function planStartDefaults(admin: SupabaseClient, orgId: string): Promise<{ planStartDefault: string | null; packageStartDefault: string | null }> {
  try {
    const today = ymdInZone(new Date(), await loadOrgTimeZone(admin, orgId))
    return { planStartDefault: addDaysYmd(today, 7), packageStartDefault: packageStartDefault(today) }
  } catch {
    return { planStartDefault: null, packageStartDefault: null }
  }
}

const UNIT: Record<BillingBasis, string> = { per_visit: 'visit', per_month: 'month', per_year: 'year', per_hour: 'hour' }

/** The template's own price for a recurring line (its first price tier): what the price lock compares a salesperson's price with. Null = none to compare with. */
export function recurringListPrice(template: { pricing: { tiers: Array<{ price: number }> } }): number | null {
  const p = template.pricing.tiers[0]?.price
  return typeof p === 'number' && Number.isFinite(p) && p > 0 ? p : null
}

/**
 * Stored recurring lines for the send gate: a recurring line with no `list_price` gets its template's price (a missing template or tier = none,
 * so the lock counts it as typed). Read failures throw.
 */
export async function fillRecurringListPrices<T extends Record<string, unknown>>(admin: SupabaseClient, orgId: string, lines: readonly T[]): Promise<T[]> {
  const out: T[] = []
  for (const l of lines) {
    if (!isRecurringLine(l as { service_plan_template_id?: string | null }) || (l.list_price != null && Number.isFinite(Number(l.list_price)))) {
      out.push(l)
      continue
    }
    const t = await loadTemplate(admin, orgId, String(l.service_plan_template_id))
    const lp = t ? recurringListPrice(t) : null
    out.push(lp == null ? l : { ...l, list_price: lp })
  }
  return out
}

/** Check + normalise the recurring lines of a builder save. Lines with no template pass through untouched. `withList` (price lock on) stamps the template's price. */
export async function cleanRecurringLines<T extends Record<string, unknown>>(admin: SupabaseClient, orgId: string, lines: readonly T[], opts: { withList?: boolean; softWashTemplateId?: string } = {}): Promise<{ ok: true; lines: T[] } | { ok: false; error: string }> {
  if (!lines.some((l) => isRecurringLine(l as { service_plan_template_id?: string | null }))) return { ok: true, lines: [...lines] }
  if (opts.softWashTemplateId) {
    // The door soft wash sale (lib/soft-wash-db.ts): its own switch instead of online quotes, and ONLY its own template.
    const f = await loadOrgFeatures(admin, orgId)
    if (!f.servicePlans || !f.softWash) return { ok: false, error: 'Soft wash is not turned on.' }
    if (lines.some((l) => isRecurringLine(l as { service_plan_template_id?: string | null }) && l.service_plan_template_id !== opts.softWashTemplateId)) return { ok: false, error: 'That plan template is not offered on quotes.' }
  } else if (!(await recurringQuoteLinesOn(admin, orgId))) return { ok: false, error: 'Recurring service lines need Service plans and Online quote approval turned on.' }
  const out: T[] = []
  for (const l of lines) {
    if (!isRecurringLine(l as { service_plan_template_id?: string | null })) {
      out.push(l)
      continue
    }
    const t = await loadTemplate(admin, orgId, String(l.service_plan_template_id))
    if (!t || !templateOfferedOnQuote({ active: t.active, billing_basis: t.billing_basis, allowCustom: t.pricing.allowCustom })) return { ok: false, error: 'That plan template is not offered on quotes.' }
    const price = Number(l.unit_price)
    if (!Number.isFinite(price) || price <= 0 || price > 1_000_000) return { ok: false, error: `Enter a price for ${t.name}.` }
    if (!isYmd(l.plan_start_date)) return { ok: false, error: `Pick the start date for ${t.name}.` }
    const wd = l.plan_weekday
    if (wd != null && wd !== '' && !(Number.isInteger(Number(wd)) && Number(wd) >= 0 && Number(wd) <= 6)) return { ok: false, error: 'Pick a valid visit day.' }
    out.push({
      ...l,
      service_plan_template_id: t.id,
      plan_start_date: l.plan_start_date,
      plan_weekday: wd == null || wd === '' ? null : Number(wd),
      name: String(l.name ?? '').trim() || t.name,
      category: 'Recurring service',
      unit: UNIT[t.billing_basis],
      quantity: 1,
      unit_price: roundMoney(price),
      // The browser never names the list price; with the lock on the server stamps the template's own.
      list_price: opts.withList ? recurringListPrice(t) : undefined,
      line_total: 0,
      is_adder: false,
      price_type: null,
      taxable: null,
    })
  }
  return { ok: true, lines: out }
}
