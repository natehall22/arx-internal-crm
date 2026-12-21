/**
 * The door soft wash cancellation notice, filled in (server only). ONE function for the signing page (as if signed now) and the
 * approval snapshot (what the signed PDF prints): the transaction day in the COMPANY's time zone, the cancel-by day from
 * `cancelByYmd` (16 CFR 429, lib/door-sale-cancel.ts), and the seller from the company's own document brand.
 *
 * A brand that cannot be read, or a company with no office address, gives null: the notice must name the seller and where to
 * send the cancellation, so a door sale is not signed without it (approveQuote refuses; the page says to contact the company).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import type { DoorSaleCancelFacts } from '@/lib/contracts/terms'
import { cancelByYmd } from '@/lib/door-sale-cancel'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { brandDocument, getOrgBrandResult } from '@/lib/org-brand'
import { ymdInZone } from '@/lib/service-plans'

export async function softWashCancelFacts(admin: SupabaseClient, orgId: string, at: Date = new Date()): Promise<DoorSaleCancelFacts | null> {
  const { brand, ok } = await getOrgBrandResult(admin, orgId)
  if (!ok) return null
  const doc = brandDocument(brand)
  const name = (doc.legalName || doc.name || '').trim()
  if (!name || doc.addressLines.length === 0) return null
  const transactionDate = ymdInZone(at, await loadOrgTimeZone(admin, orgId))
  return { transactionDate, cancelBy: cancelByYmd(transactionDate), sellerName: name, sellerAddress: doc.addressLines }
}
