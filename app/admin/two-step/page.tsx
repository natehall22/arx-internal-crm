import { redirect } from 'next/navigation'

import Nav from '@/components/Nav'
import SettingsBackLink from '@/components/admin/SettingsBackLink'
import TwoStepAdminCard from '@/components/two-step/TwoStepAdminCard'
import { PageHeader } from '@/components/ui'
import { requireAuth } from '@/lib/auth'
import { isOwnerProfile } from '@/lib/super-admin'

export const dynamic = 'force-dynamic'

export default async function TwoStepAdminPage() {
  const { profile, support } = await requireAuth({ next: '/admin/two-step' })
  // Owners only — and never from inside a support session.
  if (!isOwnerProfile(profile) || support) redirect('/admin')
  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <main className="mx-auto max-w-4xl px-4 py-4 sm:px-6">
        <SettingsBackLink />
        <PageHeader title="Two-step sign-in" subtitle="Owners, admins and operations must enter a code from their phone when they sign in. Anyone else can turn it on in My settings." />
        <TwoStepAdminCard />
      </main>
    </div>
  )
}
