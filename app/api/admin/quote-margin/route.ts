import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { loadPriceItems } from '@/lib/hourly-billing-db'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { mergeOrgSettings } from '@/lib/org-settings'
import { parseQuoteMarginPatch, QUOTE_MARGIN_SETTINGS_KEY, readQuoteMarginSettings } from '@/lib/quote-margin'
import { isSuperAdmin } from '@/lib/super-admin'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/** Settings → Quotes → Margin and travel. Owners only (they set what everyone quotes against). */
async function owner(request: Request | null) {
  if (request && crossSiteWrite(request)) return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) } as const
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) } as const
  }
  if (!isSuperAdmin(profile as never)) return { error: NextResponse.json({ error: 'Only owners can change margin and travel settings' }, { status: 403 }) } as const
  return { admin: createServiceClient(), orgId: profile.org_id as string } as const
}

async function view(admin: ReturnType<typeof createServiceClient>, orgId: string) {
  const [{ data, error }, items] = await Promise.all([admin.from('orgs').select('settings').eq('id', orgId).maybeSingle(), loadPriceItems(admin, orgId)])
  if (error) throw new Error(`quote margin: read settings: ${error.message}`)
  const tripChoices = Array.from(items.values())
    .filter((i) => i.active && i.unit !== 'hour')
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((i) => ({ id: i.id, name: i.name, rateCents: Math.round(i.unitPrice * 100) }))
  return { settings: readQuoteMarginSettings((data as { settings?: unknown } | null)?.settings), tripChoices }
}

export async function GET() {
  const o = await owner(null)
  if ('error' in o) return o.error
  try {
    return NextResponse.json(await view(o.admin, o.orgId))
  } catch {
    return NextResponse.json({ error: 'Could not load the settings' }, { status: 503 })
  }
}

/** PATCH { quoteMargin: { panel?, targetPercent?, overheadCents?, sodWastePercent?, tripMinMiles?, tripItemId? } } (null clears). */
export async function PATCH(request: Request) {
  const o = await owner(request)
  if ('error' in o) return o.error
  const parsed = parseQuoteMarginPatch(await request.json().catch(() => null))
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
  if (typeof parsed.set.tripItemId === 'string') {
    let items
    try {
      items = await loadPriceItems(o.admin, o.orgId)
    } catch {
      return NextResponse.json({ error: 'Could not check the price book. Try again.' }, { status: 503 })
    }
    if (!items.has(parsed.set.tripItemId)) return NextResponse.json({ error: 'Pick the trip charge from your price book' }, { status: 400 })
  }
  const { error } = await mergeOrgSettings(o.admin, o.orgId, parsed.set, { path: [QUOTE_MARGIN_SETTINGS_KEY], remove: parsed.remove })
  if (error) return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  try {
    return NextResponse.json({ ok: true, ...(await view(o.admin, o.orgId)) })
  } catch {
    return NextResponse.json({ ok: true })
  }
}
