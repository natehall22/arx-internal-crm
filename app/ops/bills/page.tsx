export const dynamic = 'force-dynamic'

import { notFound } from 'next/navigation'

import SupplierBills from '@/components/bills/SupplierBills'
import { PageShell } from '@/components/ui/page-shell'
import { requireAuth } from '@/lib/auth'
import { loadBillsPage } from '@/lib/bills-page-db'
import { requireOrgFeaturePage } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'

/**
 * Money → Supplier bills (company switch `tradeBills`, default off → 404): what is owed to whom, and the one place to type a bill in.
 * Who: `mayOpenBills` (lib/trade-bills-access.ts), the same people as the Bills card on a job; everyone else 404.
 * ?bill=<id> opens that bill (Today's "Vendor bills due"); ?add=1&job=<id> starts a bill for that job (the job page).
 */
export default async function SupplierBillsPage({ searchParams }: { searchParams?: { bill?: string; add?: string; job?: string } }) {
  const { profile } = await requireAuth()
  await requireOrgFeaturePage(profile.org_id, 'tradeBills')
  const r = await loadBillsPage(createServiceClient(), profile).catch((e) => { console.error('[supplier bills page]', e); return null })
  if (r && !r.ok) notFound()
  const one = (v: unknown) => (typeof v === 'string' && v ? v : null)
  return (
    <PageShell width="detail">
      <SupplierBills initial={r?.page ?? null} startBill={one(searchParams?.bill)} startAdd={searchParams?.add === '1' ? { jobId: one(searchParams?.job) } : null} />
    </PageShell>
  )
}
