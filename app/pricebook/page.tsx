import { requireAuth } from '@/lib/auth'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import Nav from '@/components/Nav'
import { formatItemPrice } from '@/lib/format'
import { redirect } from 'next/navigation'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { isBarredFromSalesDocAccess } from '@/lib/permissions'
import PricebookView, { type PricebookRow } from '@/components/pricebook/PricebookView'
import { canEditProposalSettings } from '@/lib/price-list-access'
import { loadOrgSalesTax } from '@/lib/sales-tax-server'
import { stripPricebookCosts } from '@/lib/pricebook-costs'
import { canSeeFinancials } from '@/lib/financials-access'
import { itemsForList, readPriceOptions } from '@/lib/price-list'
import { loadPriceLists } from '@/lib/price-list-server'

// Same role rule as the item image route (/api/admin/pricing/items/[id]/image)
const PRICEBOOK_IMAGE_EDIT_ROLES = new Set(['admin', 'operations'])

export default async function PricebookPage({ searchParams }: { searchParams?: { list?: string | string[] } }) {
  const { profile, authUser: user } = await requireAuth()
  const supabase = createClient()
  const admin = createServiceClient()
  
  const pricebookPermissions = await resolveEffectivePermissionNames(admin, user.id, profile)
  let customRoleName: string | null = null
  let customRoleDisplayName: string | null = null
  if (profile.custom_role_id) {
    const { data: customRole } = await admin
      .from('custom_roles')
      .select('name, display_name')
      .eq('id', profile.custom_role_id)
      .maybeSingle()
    customRoleName = customRole?.name ?? null
    customRoleDisplayName = customRole?.display_name ?? null
  }
  if (
    isBarredFromSalesDocAccess({
      role: profile.role,
      customRoleName,
      customRoleDisplayName,
      permissionNames: pricebookPermissions.permissionNames,
    })
  ) {
    redirect('/dashboard')
  }
  if (
    !pricebookPermissions.fullAccess &&
    !pricebookPermissions.permissionNames.has('pricebook:view') &&
    !pricebookPermissions.permissionNames.has('pricebook:edit')
  ) {
    redirect('/dashboard')
  }

  // Get default pricebook
  const { data: defaultPricebook } = await supabase
    .from('pricebooks')
    .select('id')
    .eq('org_id', profile.org_id)
    .eq('is_default', true)
    .single()

  const pricebookId = defaultPricebook?.id

  // Service client: cost / margin columns are closed to user tokens (migration 202610290080); stripped below for anyone but owners / admins / ops.
  const { data: itemsRaw, error: itemsError } = await admin
    .from('pricebook_items')
    .select('*')
    .eq('org_id', profile.org_id)
    .eq('active', true)
    .order('category', { ascending: true })
    .order('name', { ascending: true })

  const items = stripPricebookCosts((itemsRaw ?? []) as Array<Record<string, any>>, await canSeeFinancials(admin, profile))

  // Several price lists: the picker shows one list at a time (one list = no picker, everything shown).
  const lists = await loadPriceLists(admin, profile.org_id, { includeRetired: true })
  // The picker chooses one list (company standard first, then builders by name); an unknown ?list= falls back to the default.
  const wanted = Array.isArray(searchParams?.list) ? searchParams?.list[0] : searchParams?.list
  const selected = lists.find((l) => l.id === wanted) ?? lists.find((l) => l.is_default) ?? lists[0]

  const canEditPhotos = PRICEBOOK_IMAGE_EDIT_ROLES.has(profile.role)

  // A company with sales tax switched off reads nothing about tax. An unreadable setting hides the column too.
  const showTaxable = await loadOrgSalesTax(admin, profile.org_id).then((t) => t?.enabled !== false).catch(() => false)

  const rows: PricebookRow[] = (itemsForList(items, lists.length, selected?.id ?? null) as Array<Record<string, any>>).map((item) => {
    const options = readPriceOptions(item.price_options)
    return {
      id: item.id,
      category: item.category,
      name: item.name,
      description: item.description ?? null,
      type: String(item.item_type ?? '').replace('_', ' '),
      unit: item.unit,
      price: options.length > 0 ? options.map((o) => `${o.label} ${formatItemPrice(o.price, item.unit)}`).join(' · ') : formatItemPrice(item.unit_price, item.unit),
      labor: !!item.is_labor,
      taxable: !!item.is_taxable,
      imageUrl: item.image_url ?? null,
    }
  })

  return (
    <div className="min-h-screen bg-gray-50">
      <Nav />
      <PricebookView
        rows={rows}
        lists={lists.length > 1 ? [...lists.filter((l) => !l.retired_at), ...lists.filter((l) => l.retired_at)].map((l) => ({ id: l.id, label: l.retired_at ? `${l.name} (retired)` : l.name })) : []}
        selectedList={selected?.id ?? null}
        canAdd={canEditProposalSettings(profile.role)}
        canEditPhotos={canEditPhotos}
        showTaxable={showTaxable}
        failed={!!itemsError}
      />
    </div>
  )
}
