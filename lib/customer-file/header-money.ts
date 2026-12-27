/**
 * The file's money read, once per request: the layout (header: what is owed) and the page (list and money card) share it.
 * Server only. Money is for whoever `seesFileMoney` says (lib/customer-file/overview.ts); anyone else gets null.
 */
import { cache } from 'react'

import { requireAuth } from '@/lib/auth'
import { loadLastContacts, type LastContact } from '@/lib/customer-last-contact'
import { loadHeaderExtrasOnce, seesServicePlanCards } from '@/lib/customer-file/customer-extras'
import { loadFile } from '@/lib/customer-file/load'
import { loadFileMoney } from '@/lib/customer-file/overview'
import { headerMoney, type HeaderMoney } from '@/lib/customer-file/records'
import { loadOrgProfile } from '@/lib/org-profile'
import { loadOrgTimeZone } from '@/lib/org-time-zone'
import { createServiceClient } from '@/lib/supabase/service'
import { isOwnRecordsOnly } from '@/lib/threads/visibility'
import { ymdInZone } from '@/lib/timezone'

export const loadFileMoneyOnce = cache(async (customerId: string, dealId: string) => {
  const ctx = await loadFile(customerId, dealId)
  const admin = createServiceClient()
  const orgProfile = await loadOrgProfile(admin, ctx.viewer.orgId)
  const serviceOn = !!orgProfile.features.servicePlans && seesServicePlanCards(ctx.viewer)
  const [extras, zone] = await Promise.all([loadHeaderExtrasOnce(admin, ctx.viewer, customerId).catch(() => null), loadOrgTimeZone(admin, ctx.viewer.orgId)])
  // Invoices with no job (recurring / one-off service): for the same people the invoice card was shown to; its API still says who bills.
  const billing = serviceOn && !!extras?.access.read
  const read = await loadFileMoney(admin, ctx, { service: billing })
  const today = ymdInZone(new Date(), zone)
  // Several deals, properties or lot jobs: say that the money is for more than this deal.
  const many = ctx.deals.length > 1 || (extras?.properties.filter((p) => p.active).length ?? 0) > 1 || (ctx.records?.jobs ?? []).some((j) => !j.opportunity_id)
  const scope = !many ? null : isOwnRecordsOnly(ctx.viewer) ? 'own' : ctx.viewer.categoryScope?.limited ? 'limited' : 'all'
  const first = (ctx.customer.name || '').trim().split(/\s+/)[0] || 'this customer'
  const title = !scope ? 'Money' : scope === 'own' ? `Your work for ${first}` : scope === 'limited' ? 'Money you can see' : `All work for ${first}`
  const header: HeaderMoney | null = headerMoney(read.money, read.invoices, today, !scope ? 'Owed' : scope === 'own' ? 'Owed on your work' : scope === 'limited' ? 'Owed, work you see' : 'Owed, all work')
  return { ...read, header, title, today, zone, billing, extras }
})

/** Service and builder companies show "Last contact" (roofing shows nothing new): undefined = not shown. */
export const loadLastContactOnce = cache(async (customerId: string, orgId: string): Promise<LastContact | null | undefined> => {
  const admin = createServiceClient()
  const orgProfile = await loadOrgProfile(admin, orgId)
  if (!orgProfile.features.servicePlans && !orgProfile.features.projectTools) return undefined
  const { authUser } = await requireAuth()
  return (await loadLastContacts(admin, orgId, authUser.id, [customerId])).get(customerId) ?? null
})

