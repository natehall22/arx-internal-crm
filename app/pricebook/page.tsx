import { requireAuth } from '@/lib/auth'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import Nav from '@/components/Nav'
import { redirect } from 'next/navigation'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { isBarredFromSalesDocAccess } from '@/lib/permissions'
import PricebookItemPhotoCell from '@/components/pricebook/PricebookItemPhotoCell'
import PriceListPicker from '@/components/pricebook/PriceListPicker'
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
  const { data: itemsRaw } = await admin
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

  const itemsByCategory: Record<string, any[]> = itemsForList(items, lists.length, selected?.id ?? null)
    .reduce((acc, item) => {
      if (!acc[item.category]) acc[item.category] = []
      acc[item.category].push(item)
      return acc
    }, {} as Record<string, any[]>)

  return (
    <div className="min-h-screen bg-gray-50">
      <Nav />
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <h1 className="text-3xl font-bold text-gray-900 mb-8">Pricebook</h1>

        {lists.length > 1 && selected ? (
          <PriceListPicker
            value={selected.id}
            lists={[...lists.filter((l) => !l.retired_at), ...lists.filter((l) => l.retired_at)].map((l) => ({ id: l.id, label: l.retired_at ? `${l.name} (retired)` : l.name }))}
          />
        ) : null}

        {Object.keys(itemsByCategory).length === 0 ? (
          <p className="text-base text-gray-900">No items on this price list yet.</p>
        ) : null}

        <div className="space-y-8">
          {Object.entries(itemsByCategory).map(([category, categoryItems]) => (
            <div key={category} className="bg-white shadow rounded-lg p-4 sm:p-6">
              <h2 className="text-xl font-bold text-gray-900 mb-4 capitalize">{category}</h2>
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-gray-200">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="px-3 py-3 text-left text-sm font-medium text-gray-700 uppercase tracking-wider">
                        Photo
                      </th>
                      <th className="px-3 py-3 text-left text-sm font-medium text-gray-700 uppercase tracking-wider">
                        Name
                      </th>
                      <th className="px-3 py-3 text-left text-sm font-medium text-gray-700 uppercase tracking-wider">
                        Type
                      </th>
                      <th className="px-3 py-3 text-left text-sm font-medium text-gray-700 uppercase tracking-wider">
                        Unit
                      </th>
                      <th className="px-3 py-3 text-left text-sm font-medium text-gray-700 uppercase tracking-wider">
                        Unit Price
                      </th>
                      <th className="px-3 py-3 text-left text-sm font-medium text-gray-700 uppercase tracking-wider">
                        Labor
                      </th>
                      <th className="px-3 py-3 text-left text-sm font-medium text-gray-700 uppercase tracking-wider">
                        Taxable
                      </th>
                    </tr>
                  </thead>
                  <tbody className="bg-white divide-y divide-gray-200">
                    {categoryItems.map((item: any) => (
                      <tr key={item.id}>
                        <td className="px-3 py-4 whitespace-nowrap">
                          <PricebookItemPhotoCell
                            itemId={item.id}
                            itemName={item.name}
                            initialImageUrl={item.image_url ?? null}
                            canEdit={canEditPhotos}
                          />
                        </td>
                        <td className="px-3 py-4 min-w-[10rem] text-sm font-medium text-gray-900">
                          {item.name}
                          {item.description ? <span className="block text-sm font-normal text-gray-900">{item.description}</span> : null}
                        </td>
                        <td className="px-3 py-4 whitespace-nowrap text-sm text-gray-700 capitalize">
                          {item.item_type.replace('_', ' ')}
                        </td>
                        <td className="px-3 py-4 whitespace-nowrap text-sm text-gray-700">
                          {item.unit}
                        </td>
                        <td className="px-3 py-4 text-sm text-gray-900">
                          {readPriceOptions(item.price_options).length > 0
                            ? readPriceOptions(item.price_options).map((o) => `${o.label} $${o.price.toFixed(2)}`).join(' · ')
                            : `$${item.unit_price.toFixed(2)}`}
                        </td>
                        <td className="px-3 py-4 whitespace-nowrap text-sm text-gray-700">
                          {item.is_labor ? 'Yes' : 'No'}
                        </td>
                        <td className="px-3 py-4 whitespace-nowrap text-sm text-gray-700">
                          {item.is_taxable ? 'Yes' : 'No'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
