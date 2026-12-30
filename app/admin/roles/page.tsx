import { pickTab, rolesTabsFor } from '@/lib/admin-tabs'
import { requireAuth } from '@/lib/auth'

import RolesAndPermissions from './RolesAndPermissions'

export const dynamic = 'force-dynamic'

/** Roles & permissions. Which tabs exist for this person is decided here, on the server. */
export default async function RolesAndPermissionsPage({ searchParams }: { searchParams?: { tab?: string } }) {
  const { profile } = await requireAuth()
  const tabs = rolesTabsFor(profile.role)
  return <RolesAndPermissions tabs={tabs} active={pickTab(tabs, searchParams?.tab)} />
}
