import { notFound } from 'next/navigation'

import GutterMeasureClient from '@/components/area-measure/GutterMeasureClient'
import Nav from '@/components/Nav'
import { loadAreaMeasurements, loadDealGutter, loadGutterSettings, resolveAreaMeasureTarget } from '@/lib/area-measure-db'
import { requireAuth } from '@/lib/auth'
import { gutterFromRow, type GutterMeasurement } from '@/lib/gutter-measure'
import { loadGutterItems } from '@/lib/gutter-measure-server'
import { requireOrgFeaturePage } from '@/lib/org-features-server'
import { loadOrgProfile, roofingOr } from '@/lib/org-profile'
import { orgDb } from '@/lib/supabase/org-db'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { createServiceClient } from '@/lib/supabase/service'
import { isSuperAdmin } from '@/lib/super-admin'
import { resolveThreadViewer } from '@/lib/threads/viewer'

export const dynamic = 'force-dynamic'

type SP = Record<string, string | string[] | undefined>
const one = (v: string | string[] | undefined): string | null => {
  const s = Array.isArray(v) ? v[0] : v
  return typeof s === 'string' && s.trim() ? s.trim() : null
}

/**
 * Measure gutters. Opened from a deal, lead or customer (?opportunity_id= | lead_id= | customer_id= &property_id=, optional
 * &from=<measurement id>). Company switch `gutterMeasure` (off unless turned on).
 */
export default async function GutterMeasurePage({ searchParams }: { searchParams: SP }) {
  const { profile } = await requireAuth()
  await requireOrgFeaturePage(profile.org_id, 'gutterMeasure')
  const admin = createServiceClient()
  const viewer = await resolveThreadViewer(admin, profile)
  const t = await resolveAreaMeasureTarget(admin, viewer, {
    customerId: one(searchParams.customer_id),
    propertyId: one(searchParams.property_id),
    opportunityId: one(searchParams.opportunity_id),
    leadId: one(searchParams.lead_id),
  })
  if (!t.ok) notFound()
  const target = t.target
  const orgId = viewer.orgId

  // What the screen opens with: the measurement asked for, else this deal's (the quote's own rule), else the lead's newest.
  const from = one(searchParams.from)
  let shown: GutterMeasurement | null = null
  if (from) {
    const { rows } = await loadAreaMeasurements(admin, orgId, target, 50, 'gutter')
    const row = rows.find((r) => r.id === from)
    shown = row ? gutterFromRow(row) : null
  } else if (target.opportunityId) {
    shown = await loadDealGutter(admin, orgId, target.opportunityId)
  } else if (target.leadId) {
    const { rows } = await loadAreaMeasurements(admin, orgId, { leadId: target.leadId }, 1, 'gutter')
    shown = rows[0] ? gutterFromRow(rows[0]) : null
  }

  const db = orgDb(admin, orgId)
  let forLabel: string | null = null
  let backHref = '/today'
  if (target.customerId) {
    const { data: c } = await db.from('customers').select('name').eq('id', target.customerId).maybeSingle()
    forLabel = (c?.name as string | null) ?? null
    backHref = target.opportunityId ? `/c/${target.customerId}/d/${target.opportunityId}` : `/c/${target.customerId}`
  } else if (target.opportunityId) {
    backHref = `/opportunities/${target.opportunityId}`
  } else if (target.leadId) {
    const { data: l } = await db.from('leads').select('homeowner_name').eq('id', target.leadId).maybeSingle()
    forLabel = (l?.homeowner_name as string | null) ?? null
    backHref = `/c/lead/${target.leadId}`
  }

  const canEditSettings = isSuperAdmin(profile as never)
  const [settings, items, orgProfile, quoteBarred] = await Promise.all([loadGutterSettings(admin, orgId), loadGutterItems(admin, orgId), loadOrgProfile(admin, orgId), resolveSalesDocAccessBarred(admin, profile.id, profile)])

  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <GutterMeasureClient
        address={target.address}
        lat={target.lat}
        lng={target.lng}
        refs={{ customerId: target.customerId, propertyId: target.propertyId, opportunityId: target.opportunityId, leadId: target.leadId }}
        forLabel={forLabel}
        canQuote={!quoteBarred}
        canSave={target.canWrite}
        cannotSaveReason={target.canWrite ? null : 'Your role can look at measurements but not save them.'}
        settings={settings}
        // Prices are the owners' screen only; everyone else sees the chosen item's name.
        items={canEditSettings ? items : items.filter((i) => i.id === settings.priceItemId).map((i) => ({ id: i.id, name: i.name }))}
        canEditSettings={canEditSettings}
        roofWords={roofingOr(orgProfile, true, false)}
        initial={shown ? { runs: shown.runs, cornersSet: shown.totals.cornersSet } : null}
        backHref={backHref}
      />
    </div>
  )
}
