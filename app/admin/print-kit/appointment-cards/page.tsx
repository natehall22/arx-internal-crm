import { redirect } from 'next/navigation'
import { requireAuth } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { loadOrgProfile } from '@/lib/org-profile'
import { kitLogoHref } from '@/lib/files/files-object'
import { loadBrandKit } from '@/lib/org-brand-kit'
import { printKitBrand } from '@/lib/print-kit'
import Nav from '@/components/Nav'
import { Card, CardContent } from '@/components/ui/card'
import AppointmentCardsClient from './AppointmentCardsClient'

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

export default async function AppointmentCardsPage() {
  const { profile } = await requireAuth()
  if (!ADMIN_TOOL_ROLES.includes(profile.role)) redirect('/dashboard')
  const admin = createServiceClient()
  const orgProfile = await loadOrgProfile(admin, profile.org_id)
  // The company's own name, document logo and card words (orgs row + its brand kit, lib/print-kit.ts).
  const [{ data: org }, { kit, ok: kitOk }] = await Promise.all([
    admin.from('orgs').select('name, email, logo_url, settings').eq('id', profile.org_id).maybeSingle(),
    loadBrandKit(admin, profile.org_id),
  ])
  // Cards are printed from this screen: never print them without the company's own card words and logo.
  if (!kitOk) {
    return (
      <div className="min-h-screen bg-white">
        <Nav />
        <main className="mx-auto max-w-xl p-6">
          <Card role="alert">
            <CardContent className="p-4 text-base text-gray-900">Couldn&apos;t load your company&apos;s card settings. Try again.</CardContent>
          </Card>
        </main>
      </div>
    )
  }
  const brand = printKitBrand(orgProfile, { name: org?.name ?? '', logoHref: kitLogoHref(profile.org_id, org, kit.documentLogo, 'document'), printCard: kit.printCard })

  return <AppointmentCardsClient brand={brand} />
}
