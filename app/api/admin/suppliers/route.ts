/**
 * Suppliers (the vendors table as the ordering flow sees them). OWNERS ONLY (super admin or owner role):
 * a supplier's order email decides where a job's address and materials list are sent.
 *   GET  — suppliers + "last order sent to" + the recent change log
 *   POST — create or update one supplier; validated (lib/supplier-admin.ts) and logged old → new
 *   PUT  — { vendorId, subContractorId | null }: this vendor is that trade partner (or no longer). Two lists, linked; never a third.
 * Atomic save + log and the one-default-per-trade rule live in the database (save_supplier + trigger).
 */
import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'
import { papersReady } from '@/lib/trade-papers-db'
import { linkVendorToTradePartner } from '@/lib/vendor-link-db'
import { canManageSuppliers, describeChange, parseSupplierInput, type FieldChange } from '@/lib/supplier-admin'

export const dynamic = 'force-dynamic'

const BASE_COLUMNS =
  'id, updated_at, name, active, order_email, order_cc_emails, account_number, default_branch, default_delivery_notes, default_for_trades, connection_type'
// Vendor directory fields (migration 202611120090); before it is applied the list falls back to the base columns.
const COLUMNS = `${BASE_COLUMNS}, vendor_type, phone, contact_name, trades, sub_contractor_id`

async function authorize() {
  try {
    const { profile } = await requireAuthApi()
    if (!canManageSuppliers(profile)) return { error: NextResponse.json({ error: 'Only owners can manage vendors' }, { status: 403 }) }
    const planOff = await orgFeatureOffResponse(profile.org_id, 'jobCosts')
    if (planOff) return { error: planOff }
    return { profile, admin: createServiceClient() }
  } catch {
    return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  }
}

export async function GET() {
  const a = await authorize()
  if ('error' in a) return a.error
  const orgId = a.profile.org_id

  const vendorQuery = (cols: string) => a.admin.from('vendors').select(cols).eq('org_id', orgId).is('deleted_at', null).order('name')
  const [firstTry, logRes] = await Promise.all([
    vendorQuery(COLUMNS),
    a.admin
      .from('supplier_audit_log')
      .select('id, vendor_id, action, changed_at, changes, changed_by, users:changed_by(full_name)')
      .eq('org_id', orgId)
      .order('changed_at', { ascending: false })
      .limit(200),
  ])
  const suppliersRes = firstTry.error ? await vendorQuery(BASE_COLUMNS) : firstTry
  if (suppliersRes.error) return NextResponse.json({ error: 'Could not load suppliers' }, { status: 500 })
  // Subcontractors not yet in the directory: one tap adds them as vendors (they stay the same crew, not typed twice).
  const vendorRows = (suppliersRes.data ?? []) as unknown as Array<Record<string, any>>
  const linked = new Set(vendorRows.map((v) => v.sub_contractor_id).filter(Boolean))
  const subsRes = await a.admin.from('sub_contractors').select('id, company_name, contact_name, phone, email, services, active').eq('org_id', orgId).eq('active', true)
  const unlinkedSubs = ((subsRes.data ?? []) as Array<Record<string, any>>)
    .filter((x) => !linked.has(x.id))
    .map((x) => ({ id: x.id, name: x.company_name, contact_name: x.contact_name ?? null, phone: x.phone ?? null, email: x.email ?? null, services: x.services ?? [] }))

  /** Every active crew (id → name), so a vendor can say which one it is. */
  const crewNames = Object.fromEntries(((subsRes.data ?? []) as Array<Record<string, any>>).map((x) => [x.id, x.company_name]))

  // Last REAL email per supplier ("sent by hand" has no address). One small query each, so an old
  // supplier is never crowded out by newer sends to others.
  const lastOrder = new Map<string, { to: string; at: string | null; po: string }>()
  await Promise.all(
    vendorRows.map(async (s) => {
      const { data } = await a.admin
        .from('supplier_order_sends')
        .select('to_email, sent_at, po_label')
        .eq('org_id', orgId)
        .eq('vendor_id', s.id as string)
        .eq('status', 'sent')
        .neq('to_email', 'sent by hand')
        .order('sent_at', { ascending: false })
        .limit(1)
      const row = (data ?? [])[0]
      if (row) lastOrder.set(s.id as string, { to: row.to_email as string, at: row.sent_at as string | null, po: row.po_label as string })
    })
  )
  const logByVendor = new Map<string, Array<{ at: string; by: string | null; action: string; lines: string[] }>>()
  for (const row of (logRes.data ?? []) as Array<Record<string, any>>) {
    const list = logByVendor.get(row.vendor_id) ?? []
    if (list.length < 10) {
      list.push({
        at: row.changed_at,
        by: (Array.isArray(row.users) ? row.users[0]?.full_name : row.users?.full_name) ?? null,
        action: row.action,
        lines: (row.changes ?? []).map(describeChange),
      })
    }
    logByVendor.set(row.vendor_id, list)
  }

  return NextResponse.json({
    unlinkedSubs,
    crewNames,
    /** "Same as subcontractor" shows only with the rest of papers (switch on, database update run). */
    linksOn: await papersReady(a.admin, orgId).catch(() => false),
    suppliers: vendorRows.map((s) => ({
      ...s,
      last_order: lastOrder.get(s.id as string) ?? null,
      log: logByVendor.get(s.id as string) ?? [],
    })),
  })
}

const RPC_ERRORS: Array<[RegExp, number, (m: RegExpMatchArray) => string]> = [
  [/^supplier_name_required/, 400, () => 'Name is required'],
  [/^supplier_not_found/, 404, () => 'Supplier not found'],
  [/^supplier_stale/, 409, () => 'This supplier was changed by someone else since you opened it. Close and reopen it to see the latest.'],
  [/^supplier_name_taken|uq_vendors_org_name_ci/, 409, () => 'A supplier with that name already exists'],
  [/^supplier_default_clash:(.+)/, 409, (m) => `${m[1].trim()} is already the default supplier for one of those trades`],
]

export async function POST(request: NextRequest) {
  const a = await authorize()
  if ('error' in a) return a.error

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const parsed = parseSupplierInput(body)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const id = typeof body?.id === 'string' && body.id ? body.id : null
  const seen = typeof body?.updated_at === 'string' ? body.updated_at : null
  if (id && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return NextResponse.json({ error: 'Supplier not found' }, { status: 404 })
  if (id && !seen) return NextResponse.json({ error: 'Reload this supplier before saving it.' }, { status: 400 })

  // One database function does the whole save: validation of names/default trades under a lock, the vendors
  // write, the old -> new diff and the change-log row — all in one transaction (migration 202610220030).
  const { data, error } = await a.admin.rpc('save_supplier', {
    p_org: a.profile.org_id,
    p_actor: a.profile.id,
    p_id: id,
    p_expected_updated_at: seen,
    p_input: parsed.value,
  })
  if (error) {
    for (const [re, status, message] of RPC_ERRORS) {
      const m = String(error.message || '').match(re)
      if (m) return NextResponse.json({ error: message(m) }, { status })
    }
    console.error('[admin/suppliers] save failed', error.message)
    return NextResponse.json({ error: 'Could not save the supplier' }, { status: 500 })
  }
  const result = data as { id: string; updated_at: string; changes: FieldChange[]; unchanged?: boolean }
  return NextResponse.json({ supplier: { id: result.id, updated_at: result.updated_at }, changes: (result.changes ?? []).map(describeChange), unchanged: !!result.unchanged })
}

export async function PUT(request: NextRequest) {
  const a = await authorize()
  if ('error' in a) return a.error
  const planOff = await orgFeatureOffResponse(a.profile.org_id, 'tradePapers')
  if (planOff) return planOff
  if (!(await papersReady(a.admin, a.profile.org_id).catch(() => false))) return NextResponse.json({ error: 'Not ready yet. Try again later.' }, { status: 503 })
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const res = await linkVendorToTradePartner(a.admin, a.profile.org_id, a.profile.id, body?.vendorId, body?.subContractorId ?? null)
  return res.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: res.error }, { status: res.status })
}
