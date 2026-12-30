'use client'

import PageTabs from '@/components/admin/PageTabs'
import SettingsShell from '@/components/admin/SettingsShell'
import { ROLES_HREF, type RolesTab } from '@/lib/admin-tabs'

import PresetsPanel from './PresetsPanel'
import RolesPanel from './RolesPanel'

const LABELS: Record<RolesTab, string> = { roles: 'Roles', presets: 'Presets', people: 'Individual people' }

export default function RolesAndPermissions({ tabs, active }: { tabs: RolesTab[]; active: RolesTab }) {
  return (
    <SettingsShell width="list" title="Roles & permissions" subtitle="What each role, preset and person can do">
      <PageTabs base={ROLES_HREF} label="Roles and permissions" active={active} tabs={tabs.map((id) => ({ id, label: LABELS[id] }))}>
        {active === 'presets' ? <PresetsPanel /> : <RolesPanel key={active} view={active} />}
      </PageTabs>
    </SettingsShell>
  )
}
