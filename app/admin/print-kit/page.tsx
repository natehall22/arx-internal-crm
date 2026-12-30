import { redirect } from 'next/navigation'
import Link from 'next/link'
import { requireAuth } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { loadOrgProfile } from '@/lib/org-profile'
import { getOrgBrand, usesOriginalCompanyAssets } from '@/lib/org-brand'
import { doorDropAvailable, printKitAvailable, PRINT_KIT_EMPTY_TEXT } from '@/lib/print-kit'
import Nav from '@/components/Nav'
import SettingsBackLink from '@/components/admin/SettingsBackLink'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

const ADMIN_TOOL_ROLES = [
  'admin',
  'owner',
  'regional_manager',
  'regional_setter_manager',
  'sales_manager',
  'setter_manager',
  'manager',
  'operations',
]

export default async function PrintKitPage() {
  const { profile } = await requireAuth()
  if (!ADMIN_TOOL_ROLES.includes(profile.role)) redirect('/dashboard')
  const orgProfile = await loadOrgProfile(createServiceClient(), profile.org_id)

  const available = printKitAvailable(orgProfile, usesOriginalCompanyAssets(await getOrgBrand(createServiceClient(), profile.org_id)))
  const printTools = available
    ? [
        ...(doorDropAvailable(orgProfile)
          ? [{ title: 'Door Drop Kit', description: 'Buyer/seller letter and #10 envelope print kit', href: '/admin/door-drop' }]
          : []),
        {
          title: 'Appointment Cards',
          description: 'Four-up field marketer appointment cards on Letter paper',
          href: '/admin/print-kit/appointment-cards',
        },
      ]
    : []

  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <div className="mx-auto max-w-5xl px-4 py-8">
        <SettingsBackLink />
        <div className="mb-8">
          <h1 className="look-h1 text-ui-title text-ink">Print Kit</h1>
          <p className="mt-2 text-sm text-ink">Printable field marketing pieces and sales leave-behinds.</p>
        </div>

        {printTools.length === 0 ? <p className="text-base font-semibold text-ink">{PRINT_KIT_EMPTY_TEXT}</p> : null}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {printTools.map((tool) => (
            <Link
              key={tool.href}
              href={tool.href}
              className="block rounded-lg border border-surface-line bg-white p-6 shadow-sm transition hover:border-blue-300 hover:shadow-md"
            >
              <h2 className="text-lg font-semibold text-ink">{tool.title}</h2>
              <p className="mt-2 text-sm leading-6 text-ink">{tool.description}</p>
              <span className="mt-5 inline-flex text-sm font-semibold text-blue-700">Open tool</span>
            </Link>
          ))}
        </div>
      </div>
    </div>
  )
}
