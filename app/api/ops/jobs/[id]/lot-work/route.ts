import { NextRequest, NextResponse } from 'next/server'

import { loadLotBudgetsSafe } from '@/lib/lot-budget-db'
import { loadCrossLotLinks } from '@/lib/lot-po-billing-db'
import { loadLotContext } from '@/lib/lot-jobs'
import { lotWorkGate } from '@/lib/lot-work-access'
import { addLotWorkLine, loadLotWork, parseAddLotWork } from '@/lib/lot-work-db'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { loadLotPallets } from '@/lib/lot-pallets-db'
import { loadCustomerCatalog } from '@/lib/one-off-invoice'

export const dynamic = 'force-dynamic'

/** GET — the lot's work lines, "Work to bill" and the builder's PO budget (money only for people with money access), the builder's PO # and, for editors, the price-list items to pick from. */
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const g = await lotWorkGate(params.id)
  if (!g.ok) return g.res
  const { c } = g
  if (!c.canSeeBoard) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const lot = await loadLotContext(c.admin, params.id, c.orgId)
  if (!lot) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  const work = await loadLotWork(c.admin, c.orgId, params.id, c.withMoney)
  if (!work.ok) return NextResponse.json({ error: work.error }, { status: work.status })
  const catalog = c.canEdit && lot.customerId ? (await loadCustomerCatalog(c.admin, c.orgId, lot.customerId, { propertyId: lot.propertyId })).map((i) => ({ ...i, unitPriceCents: c.withMoney ? i.unitPriceCents : null, options: i.options.map((o) => ({ ...o, priceCents: c.withMoney ? o.priceCents : null })), breaks: i.breaks.map((b) => ({ ...b, priceCents: c.withMoney ? b.priceCents : null })), smallOrder: i.smallOrder ? { ...i.smallOrder, priceCents: c.withMoney ? i.smallOrder.priceCents : null } : null })) : []
  // A count only (never a price). Absent before migration 202612190030: the card then hides the field.
  const found = (await loadLotPallets(c.admin, c.orgId, [params.id]).catch(() => new Map())).get(params.id) ?? null
  const tz = found?.at ? await loadOrgTimeZone(c.admin, c.orgId).catch(() => null) : null
  const atText = found?.at && tz ? new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(found.at)) : null
  const pallets = found ? { ...found, atText } : null
  // The builder's PO budget: money access only; `budget` null = not known. Hidden entirely before migration 202612190040.
  const budgets = c.withMoney ? await loadLotBudgetsSafe(c.admin, c.orgId, [params.id]) : null
  const budget = budgets?.ready ? { value: budgets.byJob.get(params.id) ?? null, canEdit: c.canEdit } : null
  // Invoices billed across lots ("Billed on lot X's PO" / "Covers work on lot Y"): money access only; null before migration 202612190040.
  const links = c.withMoney ? await loadCrossLotLinks(c.admin, c.orgId, params.id) : null
  const crossLot = links?.ready ? { out: links.out, in: links.in } : null
  return NextResponse.json({ pallets, lines: work.lines, workToBillCents: work.workToBillCents, po: lot.po, canEdit: c.canEdit, mayChangePrice: c.mayChangePrice, catalog, budget, crossLot })
}

/** POST — add a priced line from the builder's price list (jobs:edit). The price is read from the list here; a different price needs money access and a reason. */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await lotWorkGate(params.id)
  if (!g.ok) return g.res
  const { c } = g
  if (!c.canEdit) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const body = await req.json().catch(() => null)
  const parsed = parseAddLotWork(body)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status })
  const made = await addLotWorkLine(c.admin, c.orgId, c.userId, params.id, parsed.value, c.mayChangePrice)
  if (!made.ok) return NextResponse.json({ error: made.error }, { status: made.status })
  return NextResponse.json({ id: made.id }, { status: 201 })
}
